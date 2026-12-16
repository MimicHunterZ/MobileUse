package io.github.mimichunterz.mobileuse.sdk

import io.github.mimichunterz.mobileuse.core.MobileUseException
import io.github.mimichunterz.mobileuse.core.MobileUseModule
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.ProtocolMethods
import java.util.ServiceLoader
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking

class ModuleRegistrationTest {
    @Test
    fun advertisedServiceDispatchesBothTreeEncoders() = runBlocking {
        val module = ServiceLoader.load(MobileUseModule::class.java, MobileUseSdk::class.java.classLoader).single()
        val method = ProtocolMethods.UI_GET_TREE_METHOD
        assertEquals(
            setOf(ProtocolMethods.UI_GET_TREE, ProtocolMethods.UI_PREPARE_TAP),
            module.methods.map { "${module.name}.$it" }.toSet(),
        )
        assertEquals(ErrorCode.INVALID_ARGS, assertFailsWith<MobileUseException> {
            module.handle(ProtocolMethods.UI_PREPARE_TAP_METHOD, emptyMap())
        }.code)
        assertNull(module.handleStream("3", ProtocolMethods.UI_PREPARE_TAP_METHOD, emptyMap()))

        assertEquals(ErrorCode.UNSUPPORTED, assertFailsWith<MobileUseException> {
            module.handle("unregistered", emptyMap())
        }.code)
        assertNull(module.handleStream("2", "unregistered", emptyMap()))

        // Cancellation reaches the capture boundary without requiring an Android main thread.
        launch {
            coroutineContext.cancel()
            assertEquals(ErrorCode.TIMEOUT, assertFailsWith<MobileUseException> {
                module.handle(method, emptyMap())
            }.code)
            assertEquals(ErrorCode.TIMEOUT, assertFailsWith<MobileUseException> {
                module.handleStream("1", method, emptyMap())
            }.code)
        }.join()
    }
}
