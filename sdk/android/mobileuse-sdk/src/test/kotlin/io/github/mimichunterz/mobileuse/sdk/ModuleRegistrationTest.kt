package io.github.mimichunterz.mobileuse.sdk

import io.github.mimichunterz.mobileuse.core.MobileUseException
import io.github.mimichunterz.mobileuse.core.MobileUseModule
import io.github.mimichunterz.mobileuse.core.RequestCancellation
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.ProtocolMethods
import java.util.ServiceLoader
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull

class ModuleRegistrationTest {
    @Test
    fun advertisedServiceDispatchesBothTreeEncoders() {
        val module = ServiceLoader.load(MobileUseModule::class.java, MobileUseSdk::class.java.classLoader).single()
        val method = module.methods.single()
        assertEquals(ProtocolMethods.UI_GET_TREE, "${module.name}.$method")

        // Cancellation reaches the capture boundary without requiring an Android main thread.
        val cancelled = RequestCancellation().apply { cancel() }
        assertEquals(ErrorCode.TIMEOUT, assertFailsWith<MobileUseException> {
            module.handle(method, emptyMap(), cancelled)
        }.code)
        assertEquals(ErrorCode.TIMEOUT, assertFailsWith<MobileUseException> {
            module.handleStream("1", method, emptyMap(), cancelled)
        }.code)

        val active = RequestCancellation()
        assertEquals(ErrorCode.UNSUPPORTED, assertFailsWith<MobileUseException> {
            module.handle("unregistered", emptyMap(), active)
        }.code)
        assertNull(module.handleStream("2", "unregistered", emptyMap(), active))
    }
}
