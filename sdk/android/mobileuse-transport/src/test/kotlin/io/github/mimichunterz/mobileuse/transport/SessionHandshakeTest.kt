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
    private val probeId = "6af206b5-52d3-4503-880d-36cf61507916"
    private val probe = RpcEvent(ProtocolMethods.LOGS_PROBE, mapOf("id" to JsonString(probeId)))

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
        assertEquals(reason, readHandshake(frames(reject)))
    }

    @Test
    fun `rejects premature messages and invalid handshake payloads before dispatch`() {
        for (message in listOf(
            ping,
            probe,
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
    fun `only probes write to logs and only pings receive replies`() {
        val ids = mutableListOf<String>()
        assertNull(handleSessionEvent(probe, ids::add))
        assertEquals(RpcEvent(ProtocolMethods.PONG, ping.params), handleSessionEvent(ping, ids::add))
        assertEquals(listOf(probeId), ids)
    }

    @Test
    fun `rejects repeated handshakes and malformed probes without logging their payloads`() {
        val ids = mutableListOf<String>()
        for (event in listOf(
            welcome,
            reject,
            probe.copy(params = null),
            probe.copy(params = mapOf("id" to JsonString(probeId.uppercase()))),
            probe.copy(params = mapOf("id" to JsonString("$probeId\n"))),
            probe.copy(params = probe.params.orEmpty() + ("extra" to JsonString("unexpected"))),
        )) {
            assertFailsWith<ProtocolDecodeException> { handleSessionEvent(event, ids::add) }
        }
        assertEquals(emptyList(), ids)
    }
}
