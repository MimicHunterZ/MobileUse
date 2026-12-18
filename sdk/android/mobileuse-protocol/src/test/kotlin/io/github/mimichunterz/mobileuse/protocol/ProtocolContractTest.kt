package io.github.mimichunterz.mobileuse.protocol

import kotlin.test.Test
import kotlin.test.assertEquals

class ProtocolContractTest {
    @Test
    fun `wire round trip distinguishes null results from cancellation and requests from events`() {
        val messages = listOf(
            RpcRequest("1", ProtocolMethods.UI_GET_TREE),
            RpcSuccessResponse("1", JsonNull),
            RpcErrorResponse("1", RpcError(ErrorCode.NOT_FOUND, "missing")),
            RpcCancel("1"),
            RpcEvent(ProtocolMethods.PING),
        )
        for (message in messages) {
            val wire = JsonCodec.stringify(message.toJson())
            assertEquals(message, RpcMessage.fromJson(JsonCodec.parse(wire)))
        }
    }
}
