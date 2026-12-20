package io.github.mimichunterz.mobileuse.sdk

import android.app.Application
import io.github.mimichunterz.mobileuse.core.ForegroundTracker
import io.github.mimichunterz.mobileuse.core.MobileUseContext
import io.github.mimichunterz.mobileuse.core.RpcRouter
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.ProtocolMethods
import io.github.mimichunterz.mobileuse.protocol.RpcCodec
import io.github.mimichunterz.mobileuse.protocol.RpcErrorResponse
import io.github.mimichunterz.mobileuse.protocol.RpcRequest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking

class ModuleRegistrationTest {
    private fun decodeRequest(json: String): RpcRequest =
        assertIs(RpcCodec.decode(json.encodeToByteArray()))

    @Test
    fun builtInModulesRegisterAndDispatchThroughRouter() = runBlocking {
        val router = RpcRouter()
        val ctx = MobileUseContext(
            application = Application(),
            foregroundTracker = ForegroundTracker(),
            providers = emptyList(),
            adapters = emptyList(),
        )
        router.register(UiModule(), ctx)
        router.register(EvalModule(), ctx)

        val descriptors = router.descriptors().associateBy { it.name }
        assertEquals(
            setOf(ProtocolMethods.UI_GET_TREE_METHOD, ProtocolMethods.UI_LOCATE_METHOD),
            descriptors.getValue(ProtocolMethods.UI_MODULE).methods.toSet(),
        )
        assertEquals(
            setOf(ProtocolMethods.RUNTIME_EVAL_METHOD),
            descriptors.getValue(ProtocolMethods.RUNTIME_MODULE).methods.toSet(),
        )

        val unsupported = assertIs<RpcErrorResponse>(
            router.dispatch(decodeRequest("""{"id":"1","method":"${ProtocolMethods.UI_MODULE}.unregistered"}""")),
        )
        assertEquals(ErrorCode.UNSUPPORTED, unsupported.error.code)

        val unsupportedEncoded = assertIs<RpcErrorResponse>(
            RpcCodec.decode(
                router.dispatchEncoded(decodeRequest("""{"id":"2","method":"${ProtocolMethods.UI_MODULE}.unregistered"}""")),
            ),
        )
        assertEquals(ErrorCode.UNSUPPORTED, unsupportedEncoded.error.code)

        // Cancellation reaches the capture boundary without requiring an Android main thread.
        var cancelledDispatch = false
        var cancelledEncoded = false
        launch {
            coroutineContext.cancel()
            try {
                router.dispatch(decodeRequest("""{"id":"3","method":"${ProtocolMethods.UI_GET_TREE}"}"""))
            } catch (_: CancellationException) {
                cancelledDispatch = true
            }
            try {
                router.dispatchEncoded(decodeRequest("""{"id":"4","method":"${ProtocolMethods.UI_GET_TREE}"}"""))
            } catch (_: CancellationException) {
                cancelledEncoded = true
            }
        }.join()
        assertTrue(cancelledDispatch)
        assertTrue(cancelledEncoded)
        router.detachAll()
    }
}
