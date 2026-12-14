package io.github.mimichunterz.mobileuse.core

import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.JsonNumber
import io.github.mimichunterz.mobileuse.protocol.JsonValue
import io.github.mimichunterz.mobileuse.protocol.RpcErrorResponse
import io.github.mimichunterz.mobileuse.protocol.RpcRequest
import io.github.mimichunterz.mobileuse.protocol.RpcSuccessResponse
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs

class RpcRouterTest {
    private class ProbeModule(
        private val onHandle: (RequestCancellation) -> JsonValue,
    ) : MobileUseModule {
        override val name: String = "probe"
        override val version: Int = 1
        override val methods: List<String> = listOf("run")

        override fun handle(
            method: String,
            params: Map<String, JsonValue>,
            cancellation: RequestCancellation,
        ): JsonValue = onHandle(cancellation)
    }

    @Test
    fun forwardsCallerTimeoutMsAndDefaultsToTenSeconds() {
        val router = RpcRouter()
        var observedTimeout: Long? = null
        router.register(
            ProbeModule { cancellation ->
                observedTimeout = cancellation.timeoutMs
                JsonNumber.of(cancellation.timeoutMs)
            },
            testContext(),
        )

        val custom = assertIs<RpcSuccessResponse>(
            router.dispatch(RpcRequest(id = "1", method = "probe.run", timeoutMs = 2_500)),
        )
        assertEquals(2_500L, observedTimeout)
        assertEquals(JsonNumber.of(2_500L), custom.result)

        val defaulted = assertIs<RpcSuccessResponse>(
            router.dispatch(RpcRequest(id = "2", method = "probe.run")),
        )
        assertEquals(RequestCancellation.DEFAULT_TIMEOUT_MS, observedTimeout)
        assertEquals(JsonNumber.of(RequestCancellation.DEFAULT_TIMEOUT_MS), defaulted.result)
    }

    @Test
    fun rejectsNonPositiveTimeoutMsBeforeInvokingModule() {
        val router = RpcRouter()
        var invoked = false
        router.register(
            ProbeModule {
                invoked = true
                JsonNumber.of(1)
            },
            testContext(),
        )

        for (badTimeout in listOf(0, -100)) {
            val response = assertIs<RpcErrorResponse>(
                router.dispatch(RpcRequest(id = "bad-$badTimeout", method = "probe.run", timeoutMs = badTimeout)),
            )
            assertEquals(ErrorCode.INVALID_ARGS, response.error.code)
        }
        assertFalse(invoked)
    }

    private fun testContext(): MobileUseContext =
        MobileUseContext(
            application = android.app.Application(),
            registry = NodeRegistry(),
            foregroundTracker = ForegroundTracker(),
            providers = emptyList(),
            adapters = emptyList(),
        )
}
