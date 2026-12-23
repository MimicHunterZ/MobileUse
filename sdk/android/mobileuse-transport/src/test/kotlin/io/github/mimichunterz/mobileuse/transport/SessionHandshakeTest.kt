package io.github.mimichunterz.mobileuse.transport

import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.ProtocolConstants
import io.github.mimichunterz.mobileuse.protocol.ProtocolMethods
import io.github.mimichunterz.mobileuse.protocol.SessionRejectParams
import io.github.mimichunterz.mobileuse.protocol.SessionWelcomeParams
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull

class SessionHandshakeTest {
    private val version = ProtocolConstants.PROTOCOL_VERSION
    private val welcome = RpcEvent(
        ProtocolMethods.SESSION_WELCOME,
        GeneratedWireCodec.encodeSessionWelcomeParams(SessionWelcomeParams(version, "1", "s")).entries,
    )
    private val reason = SessionRejectParams(ErrorCode.PROTOCOL_MISMATCH, "unsupported", version)
    private val reject = RpcEvent(
        ProtocolMethods.SESSION_REJECT,
        GeneratedWireCodec.encodeSessionRejectParams(reason).entries,
    )
    private val ping = RpcEvent(ProtocolMethods.PING, mapOf("ts" to JsonNumber.of(42)))

    private fun frames(vararg messages: RpcMessage): DataInputStream {
        val bytes = ByteArrayOutputStream()
        DataOutputStream(bytes).use { output ->
            for (message in messages) {
                val payload = GeneratedWireCodec.encodeMessage(message)
                output.writeInt(payload.size)
                output.write(payload)
            }
        }
        return DataInputStream(bytes.toByteArray().inputStream())
    }

    @Test
    fun `only a complete compatible welcome opens the session and consumes exactly one frame`() {
        val input = frames(welcome, ping)
        assertNull(readHandshake(input))
        assertEquals(frames(ping).available(), input.available())
        assertEquals(RpcEvent(ProtocolMethods.PONG, ping.params), heartbeatReply(ping))
        assertEquals(reason, readHandshake(frames(reject)))
    }

    @Test
    fun `rejects premature messages and invalid handshake payloads before dispatch`() {
        for (message in listOf(
            ping,
            RpcRequest("1", ProtocolMethods.UI_GET_TREE, null, null),
            RpcCancel("1"),
            RpcSuccessResponse("1", JsonNull),
            welcome.copy(params = welcome.params.orEmpty() - "sessionId"),
            welcome.copy(params = welcome.params.orEmpty() + ("protocol" to JsonNumber.of(version + 1))),
            reject.copy(params = reject.params.orEmpty() - "message"),
        )) {
            assertFailsWith<ProtocolDecodeException> { readHandshake(frames(message, welcome)) }
        }
    }

    @Test
    fun `rejects further handshake events after welcome`() {
        assertFailsWith<ProtocolDecodeException> { heartbeatReply(welcome) }
        assertFailsWith<ProtocolDecodeException> { heartbeatReply(reject) }
    }
}
