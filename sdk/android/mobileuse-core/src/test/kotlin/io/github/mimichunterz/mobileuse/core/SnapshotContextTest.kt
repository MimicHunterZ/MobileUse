package io.github.mimichunterz.mobileuse.core

import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class SnapshotContextTest {
    @Test
    fun stopsWhenCallerAbandonsOrRpcIsCancelled() {
        val cancellation = RequestCancellation()
        var abandoned = false
        val ctx = SnapshotContext(NodeRegistry(), true, cancellation) { abandoned }
        assertTrue(ctx.isActive())
        abandoned = true
        assertFalse(ctx.isActive())
        val other = SnapshotContext(NodeRegistry(), true, cancellation) { false }
        cancellation.cancel()
        assertFalse(other.isActive())
    }
}
