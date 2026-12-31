package io.github.mimichunterz.mobileuse.transport

import android.net.LocalServerSocket
import android.net.LocalSocket
import android.os.Process
import android.util.Log
import io.github.mimichunterz.mobileuse.core.PerfRpcStatus
import io.github.mimichunterz.mobileuse.core.PerformanceContext
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.PongParams
import io.github.mimichunterz.mobileuse.protocol.ProtocolConstants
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
        listener = SessionListener(server)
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
        private val writeLock = Any()
        private val session = RpcSession(router)
        private var out: DataOutputStream? = null

        fun runLoop() {
            try {
                val input = DataInputStream(BufferedInputStream(socket.inputStream))
                val output = DataOutputStream(socket.outputStream)
                out = output

                val hello = helloSupplier(foreground.value)
                sendMessage(GeneratedWireCodec.asEvent(hello))

                val rejection = readHandshake(input)
                if (rejection != null) {
                    Log.e(TAG, "Session rejected by mobileuse-daemon: ${rejection.code.wireValue}")
                    return
                }
                var announcedForeground = hello.foreground
                session.observeForeground(foreground) { active ->
                    if (active == announcedForeground) return@observeForeground
                    sendMessage(GeneratedWireCodec.asEvent(SessionForegroundParams(active)))
                    announcedForeground = active
                }
                Log.i(TAG, "Session established with mobileuse-daemon")

                while (!closed) {
                    val payload = readFrame(input)
                    val perfEnabled = performanceEnabled()
                    val receivedAtNs = if (perfEnabled) System.nanoTime() else 0L
                    val message = GeneratedWireCodec.decodeMessage(payload)
                    val perfCtx = if (perfEnabled && message is RpcRequest) {
                        val frameDecodeNs = (System.nanoTime() - receivedAtNs).coerceAtLeast(0L)
                        PerformanceContext(message.id, receivedAtNs, frameDecodeNs)
                    } else null
                    handleMessage(message, perfCtx)
                }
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

        private fun handleMessage(
            message: RpcMessage,
            perfCtx: PerformanceContext?,
        ) {
            when (message) {
                is RpcRequest -> {
                    if (closed) return
                    session.launch(message, perfCtx) { responseBytes ->
                        if (closed) {
                            perfCtx?.emitRpc(PerfRpcStatus.CANCELLED, 0L)
                            return@launch
                        }
                        sendResponseBytes(message.id, responseBytes, perfCtx)
                    }
                }
                is RpcCancel -> {
                    session.cancel(message.id)
                }
                is RpcEvent -> sendMessage(heartbeatReply(message))
                is RpcResponse -> throw ProtocolDecodeException("Unexpected RPC response")
            }
        }

        // Oversized responses are replaced by an INTERNAL error so mobileuse-daemon never waits for a dropped frame.
        private fun sendResponseBytes(
            requestId: String,
            bytes: ByteArray,
            perfCtx: PerformanceContext?,
        ) {
            var writeNs = 0L
            try {
                if (bytes.size <= ProtocolConstants.MAX_FRAME_BYTES) {
                    writeNs = writeFrameTimed(bytes, perfCtx)
                    return
                }
                perfCtx?.markStatus(PerfRpcStatus.ERROR)
                Log.e(TAG, "Response to $requestId exceeds MAX_FRAME_BYTES: ${bytes.size}")
                val errorBytes = GeneratedWireCodec.encodeMessage(
                    RpcErrorResponse(
                        id = requestId,
                        error = RpcError(
                            code = ErrorCode.INTERNAL,
                            message = "Response of ${bytes.size} bytes exceeds the ${ProtocolConstants.MAX_FRAME_BYTES}-byte frame limit",
                            data = null,
                        ),
                    ),
                )
                if (errorBytes.size <= ProtocolConstants.MAX_FRAME_BYTES) {
                    writeNs = writeFrameTimed(errorBytes, perfCtx)
                }
            } finally {
                perfCtx?.emitRpc(writeNs)
            }
        }

        private fun writeFrameTimed(bytes: ByteArray, perfCtx: PerformanceContext?): Long {
            if (perfCtx == null) {
                writeFrame(bytes)
                return 0L
            }
            val start = System.nanoTime()
            val ok = writeFrame(bytes)
            val duration = (System.nanoTime() - start).coerceAtLeast(0L)
            if (!ok) perfCtx.markStatus(PerfRpcStatus.ERROR)
            return duration
        }

        fun sendMessage(message: RpcMessage) {
            val bytes = GeneratedWireCodec.encodeMessage(message)
            if (bytes.size > ProtocolConstants.MAX_FRAME_BYTES) {
                Log.e(TAG, "Dropping outgoing frame exceeding MAX_FRAME_BYTES: ${bytes.size}")
                return
            }
            writeFrame(bytes)
        }

        private fun writeFrame(bytes: ByteArray): Boolean {
            val output = out ?: return false
            synchronized(writeLock) {
                if (closed) return false
                try {
                    output.writeInt(bytes.size)
                    output.write(bytes)
                    output.flush()
                    return true
                } catch (_: IOException) {
                    listener.detach(this)
                    return false
                }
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
    if (length !in 1..ProtocolConstants.MAX_FRAME_BYTES) throw ProtocolDecodeException("Invalid frame length $length")
    return ByteArray(length).also(input::readFully)
}

// The first frame is consumed before the request loop can dispatch any work.
internal fun readHandshake(input: DataInputStream): SessionRejectParams? {
    val event = GeneratedWireCodec.decodeMessage(readFrame(input)) as? RpcEvent
        ?: throw ProtocolDecodeException("Expected handshake event")
    if (event.method == ProtocolMethods.SESSION_REJECT) return GeneratedWireCodec.decodeSessionRejectParams(event)
    if (event.method != ProtocolMethods.SESSION_WELCOME) throw ProtocolDecodeException("Unexpected handshake event")
    val welcome = GeneratedWireCodec.decodeSessionWelcomeParams(JsonObject(event.params.orEmpty()))
    if (welcome.protocol != ProtocolConstants.PROTOCOL_VERSION) throw ProtocolDecodeException("Incompatible protocol")
    return null
}

internal fun heartbeatReply(event: RpcEvent): RpcEvent {
    if (event.method != ProtocolMethods.PING) throw ProtocolDecodeException("Unexpected session event")
    val ping = GeneratedWireCodec.decodePingParams(event)
    return GeneratedWireCodec.asEvent(PongParams(ts = ping.ts))
}
