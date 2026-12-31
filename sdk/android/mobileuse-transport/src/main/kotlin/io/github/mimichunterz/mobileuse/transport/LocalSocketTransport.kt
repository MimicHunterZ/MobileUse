package io.github.mimichunterz.mobileuse.transport

import android.net.LocalServerSocket
import android.net.LocalSocket
import android.os.Process
import android.util.Log
import io.github.mimichunterz.mobileuse.core.PerfRpcStatus
import io.github.mimichunterz.mobileuse.core.PerformanceContext
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.PongParams
import io.github.mimichunterz.mobileuse.protocol.ProtocolConstants.MAX_FRAME_BYTES
import io.github.mimichunterz.mobileuse.protocol.ProtocolConstants.PROTOCOL_VERSION
import io.github.mimichunterz.mobileuse.protocol.ProtocolMethods
import io.github.mimichunterz.mobileuse.protocol.SessionForegroundParams
import io.github.mimichunterz.mobileuse.protocol.SessionHelloParams
import io.github.mimichunterz.mobileuse.protocol.SessionRejectParams
import java.io.BufferedInputStream
import java.io.Closeable
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.EOFException
import java.io.IOException
import kotlin.concurrent.thread
import kotlinx.coroutines.flow.StateFlow

private fun Closeable.closeQuietly() {
    try {
        close()
    } catch (_: IOException) {
    }
}

// Admission and stop must agree on who owns the accepted socket, even during a peer check.
// Closing a session can call into a host plugin, so it always happens outside the monitor.
internal class SessionListener(@Volatile private var server: Closeable?) : TransportHandle {
    val listening get() = server != null

    @Volatile
    var current: Closeable? = null
        private set

    fun attach(session: Closeable): Boolean {
        val previous = synchronized(this) {
            if (server == null) session else current.also { current = session }
        }
        previous?.close()
        return current === session
    }

    fun detach(session: Closeable) {
        synchronized(this) {
            if (current !== session) return
            current = null
        }
        session.close()
    }

    override fun stop() {
        val listener: Closeable
        val active = synchronized(this) {
            listener = server ?: return
            server = null
            current.also { current = null }
        }
        try {
            active?.close()
        } finally {
            listener.closeQuietly()
        }
    }
}

internal class LocalSocketTransport(
    private val router: RpcRouter,
    private val foreground: StateFlow<Boolean>,
    private val performanceEnabled: () -> Boolean,
    private val helloSupplier: (Boolean) -> SessionHelloParams,
) {
    private val socketName = "mobileuse_${Process.myPid()}"
    val listener: SessionListener

    init {
        val server = try {
            LocalServerSocket(socketName)
        } catch (e: IOException) {
            Log.e(TAG, "Failed to bind abstract socket @$socketName", e)
            null
        }
        // LocalServerSocket has close() on API 24 but implements Closeable only from API 28.
        listener = SessionListener(server?.let { Closeable(it::close) })
        if (server != null) {
            thread(name = "mobileuse-accept", isDaemon = true) { acceptLoop(server) }
            Log.i(TAG, "Listening on localabstract:$socketName")
        }
    }

    private fun acceptLoop(server: LocalServerSocket) {
        while (listener.listening) {
            val client = try {
                server.accept()
            } catch (_: IOException) {
                break
            }

            if (!isAuthorizedPeer(client)) {
                Log.w(TAG, "Rejected unauthorized peer connection on @$socketName")
                client.closeQuietly()
                continue
            }

            val session = ActiveSession(client)
            if (!listener.attach(session)) return
            thread(name = "mobileuse-session", isDaemon = true) { session.runLoop() }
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

    private inner class ActiveSession(private val socket: LocalSocket) : Closeable {
        private val closed get() = listener.current !== this
        private val session = RpcSession(router)

        fun runLoop() {
            try {
                val input = DataInputStream(BufferedInputStream(socket.inputStream))
                val output = DataOutputStream(socket.outputStream)

                val hello = helloSupplier(foreground.value)
                output.sendEvent(GeneratedWireCodec.asEvent(hello))

                val rejection = readHandshake(input)
                if (rejection != null) {
                    Log.e(TAG, "Session rejected by mobileuse-daemon: ${rejection.code.wireValue}")
                    return
                }
                var announcedForeground = hello.foreground
                session.observeForeground(foreground) { active ->
                    if (active == announcedForeground) return@observeForeground
                    output.sendEvent(GeneratedWireCodec.asEvent(SessionForegroundParams(active)))
                    announcedForeground = active
                }
                Log.i(TAG, "Session established with mobileuse-daemon")

                while (!closed) output.handleMessage(readFrame(input))
            } catch (_: EOFException) {
            } catch (e: IOException) {
                if (!closed) {
                    Log.d(TAG, "Session I/O ended: ${e.message}")
                }
            } catch (t: Throwable) {
                Log.w(TAG, "Session protocol error", t)
            } finally {
                listener.detach(this)
            }
        }

        private fun DataOutputStream.handleMessage(payload: ByteArray) {
            val received = if (performanceEnabled()) System.nanoTime() else null
            when (val message = GeneratedWireCodec.decodeMessage(payload)) {
                is RpcRequest -> {
                    if (closed) return
                    val perf = received?.let { PerformanceContext(message.id, it, System.nanoTime() - it) }
                    session.launch(message, perf) { bytes ->
                        if (closed) {
                            perf?.emitRpc(PerfRpcStatus.CANCELLED, 0L)
                        } else {
                            sendResponse(message.id, bytes, perf)
                        }
                    }
                }
                is RpcCancel -> session.cancel(message.id)
                is RpcEvent -> sendEvent(heartbeatReply(message))
                is RpcResponse -> throw ProtocolDecodeException("Unexpected RPC response")
            }
        }

        private fun DataOutputStream.sendEvent(event: RpcEvent) {
            val bytes = GeneratedWireCodec.encodeMessage(event)
            if (bytes.size > MAX_FRAME_BYTES) {
                Log.e(TAG, "Dropping outgoing frame exceeding MAX_FRAME_BYTES: ${bytes.size}")
                return
            }
            writeFrame(bytes)
        }

        private fun DataOutputStream.sendResponse(id: String, bytes: ByteArray, perf: PerformanceContext?) {
            var writeNs = 0L
            try {
                // An oversized result still needs an error reply with the original request ID.
                val frame = if (bytes.size <= MAX_FRAME_BYTES) bytes else {
                    perf?.markStatus(PerfRpcStatus.ERROR)
                    Log.e(TAG, "Response to $id exceeds MAX_FRAME_BYTES: ${bytes.size}")
                    val message = "Response of ${bytes.size} bytes exceeds the $MAX_FRAME_BYTES-byte frame limit"
                    val error = RpcError(ErrorCode.INTERNAL, message, data = null)
                    GeneratedWireCodec.encodeMessage(RpcErrorResponse(id, error))
                }
                if (frame.size > MAX_FRAME_BYTES) return
                val start = if (perf != null) System.nanoTime() else 0L
                val sent = writeFrame(frame)
                if (perf != null) {
                    writeNs = System.nanoTime() - start
                    if (!sent) perf.markStatus(PerfRpcStatus.ERROR)
                }
            } finally {
                perf?.emitRpc(writeNs)
            }
        }

        private fun DataOutputStream.writeFrame(bytes: ByteArray): Boolean = synchronized(this) {
            if (closed) return false
            try {
                writeInt(bytes.size)
                write(bytes)
                flush()
                true
            } catch (_: IOException) {
                listener.detach(this@ActiveSession)
                false
            }
        }

        override fun close() {
            try {
                session.close()
            } finally {
                socket.closeQuietly()
            }
        }
    }

    private companion object {
        private const val TAG = "MobileUseTransport"
        // Emulators and userdebug builds run adbd as root, so `adb forward` connects with uid 0.
        private const val UID_ROOT = 0
        private const val UID_SHELL = 2000
    }
}

private fun readFrame(input: DataInputStream): ByteArray {
    val length = input.readInt()
    if (length !in 1..MAX_FRAME_BYTES) throw ProtocolDecodeException("Invalid frame length $length")
    return ByteArray(length).also(input::readFully)
}

// The first frame is consumed before the request loop can dispatch any work.
internal fun readHandshake(input: DataInputStream): SessionRejectParams? {
    val event = GeneratedWireCodec.decodeMessage(readFrame(input)) as? RpcEvent
        ?: throw ProtocolDecodeException("Expected handshake event")
    if (event.method == ProtocolMethods.SESSION_REJECT) return GeneratedWireCodec.decodeSessionRejectParams(event)
    if (event.method != ProtocolMethods.SESSION_WELCOME) throw ProtocolDecodeException("Unexpected handshake event")
    val welcome = GeneratedWireCodec.decodeSessionWelcomeParams(JsonObject(event.params.orEmpty()))
    if (welcome.protocol != PROTOCOL_VERSION) throw ProtocolDecodeException("Incompatible protocol")
    return null
}

internal fun heartbeatReply(event: RpcEvent): RpcEvent {
    if (event.method != ProtocolMethods.PING) throw ProtocolDecodeException("Unexpected session event")
    val ping = GeneratedWireCodec.decodePingParams(event)
    return GeneratedWireCodec.asEvent(PongParams(ts = ping.ts))
}
