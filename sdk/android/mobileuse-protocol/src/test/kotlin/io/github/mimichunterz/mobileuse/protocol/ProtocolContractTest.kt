package io.github.mimichunterz.mobileuse.protocol

import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

class ProtocolContractTest {
    private fun loadFixture(): JsonObject {
        val candidates = listOf(
            File("../../protocol/fixtures/contract.json"),
            File("../../../protocol/fixtures/contract.json"),
            File("protocol/fixtures/contract.json"),
        )
        val file = candidates.firstOrNull { it.isFile }
            ?: error("Cannot locate protocol/fixtures/contract.json from ${File(".").absolutePath}")
        return JsonCodec.asObject(JsonCodec.parse(file.readText()), "fixture")
    }

    @Test
    fun `round-trips all RPC messages including null result vs cancel`() {
        val fixture = loadFixture()
        val rawMessages = JsonCodec.asArray(fixture.require("rpcMessages", "fixture"), "rpcMessages").items

        val decoded = rawMessages.map { RpcMessage.fromJson(it) }
        assertIs<RpcRequest>(decoded[0])
        assertIs<RpcSuccessResponse>(decoded[1])
        val nullResponse = assertIs<RpcSuccessResponse>(decoded[2])
        assertEquals(JsonNull, nullResponse.result)
        assertIs<RpcErrorResponse>(decoded[3])
        assertIs<RpcCancel>(decoded[4])
        assertIs<RpcEvent>(decoded[5])

        // Re-serialize and re-decode every message to prove lossless round-trip
        decoded.forEachIndexed { idx, msg ->
            val wire = JsonCodec.stringify(msg.toJson())
            val reparsed = RpcMessage.fromJson(JsonCodec.parse(wire))
            assertEquals(msg, reparsed, "Round-trip mismatch at rpcMessages[$idx]")
        }
    }

    @Test
    fun `round-trips SessionHelloParams`() {
        val fixture = loadFixture()
        val hello = SessionHelloParams.fromJson(fixture.require("sessionHello", "fixture"))
        assertEquals(ProtocolConstants.PROTOCOL_VERSION, hello.protocol)
        assertEquals(Platform.ANDROID, hello.sdk.platform)
        assertEquals(null, hello.device.simulatorUdid)

        val reparsed = SessionHelloParams.fromJson(JsonCodec.parse(JsonCodec.stringify(hello.toJson())))
        assertEquals(hello, reparsed)
    }

    @Test
    fun `round-trips UiGetTreeResult with recursive nodes and all visibility variants`() {
        val fixture = loadFixture()
        val tree = UiGetTreeResult.fromJson(fixture.require("uiGetTreeResult", "fixture"))
        val children = tree.roots.single().children.orEmpty()
        assertEquals(4, children.size)
        assertIs<NodeVisibilityHidden>(children[1].visibility)
        assertIs<NodeVisibilityOffscreen>(children[2].visibility)
        val blocked = assertIs<NodeVisibilityBlocked>(children[3].visibility)
        assertEquals(30, blocked.byId)
        assertEquals(true, blocked.inferred)

        val reparsed = UiGetTreeResult.fromJson(JsonCodec.parse(JsonCodec.stringify(tree.toJson())))
        assertEquals(tree, reparsed)
    }
}
