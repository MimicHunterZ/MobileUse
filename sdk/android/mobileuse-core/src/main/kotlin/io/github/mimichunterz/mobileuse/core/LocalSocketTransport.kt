package io.github.mimichunterz.mobileuse.core

import android.net.LocalServerSocket
import android.net.LocalSocket
import android.os.Process
import android.util.Log
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.JsonCodec
import io.github.mimichunterz.mobileuse.protocol.JsonObject
import io.github.mimichunterz.mobileuse.protocol.PingParams
import io.github.mimichunterz.mobileuse.protocol.PongParams
import io.github.mimichunterz.mobileuse.protocol.ProtocolConstants
import io.github.mimichunterz.mobileuse.protocol.ProtocolMethods
import io.github.mimichunterz.mobileuse.protocol.RpcCancel
import io.github.mimichunterz.mobileuse.protocol.RpcError
import io.github.mimichunterz.mobileuse.protocol.RpcErrorResponse
import io.github.mimichunterz.mobileuse.protocol.RpcEvent
import io.github.mimichunterz.mobileuse.protocol.RpcMessage
import io.github.mimichunterz.mobileuse.protocol.RpcRequest
import io.github.mimichunterz.mobileuse.protocol.SessionHelloParams
import io.github.mimichunterz.mobileuse.protocol.SessionRejectParams
import java.io.BufferedInputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.EOFException
import java.io.IOException
import java.nio.charset.StandardCharsets
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/**
 * Listens on Android abstract socket `mobileuse_<pid>`, enforces peer uid == shell(2000) or root(0),
 * maintains a single active session (preempting stale connections), and speaks 4-byte BE JSON frames.
 *
 * Single-use: once [stop] is called the instance cannot be restarted; [MobileUseCore] builds a new one per start.
 */
public class LocalSocketTransport(
    private val router: RpcRouter,
    private val helloSupplier: () -> SessionHelloParams,
) {
    private val running = AtomicBoolean(false)
    private val serverRef = AtomicReference<LocalServerSocket?>()
    private val activeSession = AtomicReference<ActiveSession?>()
    private val workerPool: ExecutorService = Executors.newCachedThreadPool { r ->
        Thread(r, "mobileuse-rpc-worker").apply { isDaemon = true }
    }
    private var acceptThread: Thread? = null

    public val socketName: String = "mobileuse_${Process.myPid()}"

    public fun start() {
        if (!running.compareAndSet(false, true)) return

        val server = try {
            LocalServerSocket(socketName)
        } catch (e: IOException) {
            running.set(false)
            Log.e(TAG, "Failed to bind abstract socket @$socketName", e)
            return
        }
        serverRef.set(server)

        acceptThread = Thread({ acceptLoop(server) }, "mobileuse-accept").apply {
            isDaemon = true
            start()
        }
        Log.i(TAG, "Listening on localabstract:$socketName")
    }

    public fun stop() {
        if (!running.compareAndSet(true, false)) return
        activeSession.getAndSet(null)?.close()
        try {
            serverRef.getAndSet(null)?.close()
        } catch (_: IOException) {
        }
        workerPool.shutdownNow()
    }

    private fun acceptLoop(server: LocalServerSocket) {
        while (running.get()) {
            val client = try {
                server.accept()
            } catch (_: IOException) {
                break
            }

            if (!isAuthorizedPeer(client)) {
                Log.w(TAG, "Rejected unauthorized peer connection on @$socketName")
                try {
                    client.close()
                } catch (_: IOException) {
                }
                continue
            }

            // Preempt any existing half-open session
            val session = ActiveSession(client)
            activeSession.getAndSet(session)?.close()
            Thread({ session.runLoop() }, "mobileuse-session").apply {
                isDaemon = true
                start()
            }
        }
    }

    private fun isAuthorizedPeer(socket: LocalSocket): Boolean {
        return try {
            val uid = socket.peerCredentials.uid
            uid == UID_SHELL || uid == UID_ROOT
        } catch (e: IOException) {
            Log.w(TAG, "Failed to inspect peer credentials", e)
            false
        }
    }

    private inner class ActiveSession(private val socket: LocalSocket) {
        private val closed = AtomicBoolean(false)
        private val writeLock = Any()
        private var out: DataOutputStream? = null

        fun runLoop() {
            try {
                val input = DataInputStream(BufferedInputStream(socket.inputStream))
                val output = DataOutputStream(socket.outputStream)
                out = output

                // Immediately send session.hello upon connect
                val hello = helloSupplier()
                sendMessage(RpcEvent(method = ProtocolMethods.SESSION_HELLO, params = hello.toJson().entries))

                while (!closed.get() && running.get()) {
                    val length = input.readInt()
                    if (length < 0 || length > ProtocolConstants.MAX_FRAME_BYTES) {
                        Log.w(TAG, "Closing session: invalid frame length $length")
                        break
                    }
                    val payload = ByteArray(length)
                    input.readFully(payload)
                    val text = String(payload, StandardCharsets.UTF_8)
                    val message = RpcMessage.fromJson(JsonCodec.parse(text))
                    handleMessage(message)
                }
            } catch (_: EOFException) {
                // Normal disconnect
            } catch (e: IOException) {
                if (!closed.get()) {
                    Log.d(TAG, "Session I/O ended: ${e.message}")
                }
            } catch (t: Throwable) {
                Log.w(TAG, "Session protocol error", t)
            } finally {
                close()
                activeSession.compareAndSet(this, null)
            }
        }

        private fun handleMessage(message: RpcMessage) {
            when (message) {
                is RpcRequest -> {
                    workerPool.execute {
                        if (closed.get()) return@execute
                        val response = router.dispatch(message)
                        if (!closed.get()) {
                            sendResponse(message.id, response)
                        }
                    }
                }
                is RpcCancel -> {
                    router.cancel(message.id)
                }
                is RpcEvent -> {
                    when (message.method) {
                        // Heartbeat is one-way: mused pings, the SDK only answers. A dead peer
                        // surfaces as EOF / IOException on the blocking read, so no SDK-side ping.
                        ProtocolMethods.PING -> {
                            val ping = PingParams.fromJson(JsonObject(message.params ?: emptyMap()))
                            sendMessage(
                                RpcEvent(
                                    method = ProtocolMethods.PONG,
                                    params = PongParams(ts = ping.ts).toJson().entries,
                                ),
                            )
                        }
                        ProtocolMethods.SESSION_WELCOME -> {
                            Log.i(TAG, "Session established with mused")
                        }
                        ProtocolMethods.SESSION_REJECT -> {
                            val reject = SessionRejectParams.fromJson(JsonObject(message.params ?: emptyMap()))
                            Log.e(TAG, "Session rejected by mused: ${reject.code.wireValue} ${reject.message}")
                            close()
                        }
                    }
                }
                else -> {
                    // Responses to SDK-initiated requests (unused in M1)
                }
            }
        }

        /** Sends a response; an oversized one is replaced by an INTERNAL error so mused never waits for a dropped frame. */
        private fun sendResponse(requestId: String, response: RpcMessage) {
            val bytes = encode(response)
            if (bytes.size <= ProtocolConstants.MAX_FRAME_BYTES) {
                writeFrame(bytes)
                return
            }
            Log.e(TAG, "Response to $requestId exceeds MAX_FRAME_BYTES: ${bytes.size}")
            sendMessage(
                RpcErrorResponse(
                    id = requestId,
                    error = RpcError(
                        code = ErrorCode.INTERNAL,
                        message = "Response of ${bytes.size} bytes exceeds the ${ProtocolConstants.MAX_FRAME_BYTES}-byte frame limit",
                    ),
                ),
            )
        }

        fun sendMessage(message: RpcMessage) {
            val bytes = encode(message)
            if (bytes.size > ProtocolConstants.MAX_FRAME_BYTES) {
                Log.e(TAG, "Dropping outgoing frame exceeding MAX_FRAME_BYTES: ${bytes.size}")
                return
            }
            writeFrame(bytes)
        }

        private fun encode(message: RpcMessage): ByteArray =
            JsonCodec.stringify(message.toJson()).toByteArray(StandardCharsets.UTF_8)

        private fun writeFrame(bytes: ByteArray) {
            val output = out ?: return
            synchronized(writeLock) {
                if (closed.get()) return
                try {
                    output.writeInt(bytes.size)
                    output.write(bytes)
                    output.flush()
                } catch (_: IOException) {
                    close()
                }
            }
        }

        fun close() {
            if (!closed.compareAndSet(false, true)) return
            router.cancelAll()
            try {
                socket.close()
            } catch (_: IOException) {
            }
        }
    }

    private companion object {
        private const val TAG = "MobileUseTransport"
        /** Emulators and userdebug builds run adbd as root, so `adb forward` connects with uid 0. */
        private const val UID_ROOT = 0
        private const val UID_SHELL = 2000
    }
}
