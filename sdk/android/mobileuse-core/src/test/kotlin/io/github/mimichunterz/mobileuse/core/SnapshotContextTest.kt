package io.github.mimichunterz.mobileuse.core

import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import java.util.concurrent.TimeUnit
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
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

    @Test
    fun expiresAfterCallerTimeoutAndRejectsRemainingBudget() {
        var nowNanos = Long.MAX_VALUE - TimeUnit.MILLISECONDS.toNanos(500)
        val cancellation = RequestCancellation(timeoutMs = 1_000L) { nowNanos }
        val ctx = SnapshotContext(NodeRegistry(), true, cancellation) { false }

        assertFalse(cancellation.isExpired)
        assertTrue(ctx.isActive())
        assertEquals(1_000L, cancellation.remainingMs())
        assertEquals(25L, cancellation.nextPollMs())

        nowNanos += TimeUnit.MILLISECONDS.toNanos(999)
        assertFalse(cancellation.isExpired)
        assertEquals(1L, cancellation.remainingMs())
        assertEquals(1L, cancellation.nextPollMs())

        nowNanos += TimeUnit.MILLISECONDS.toNanos(1)
        assertTrue(cancellation.isExpired)
        assertTrue(cancellation.isCancelled)
        assertFalse(ctx.isActive())
        assertEquals(
            ErrorCode.TIMEOUT,
            assertFailsWith<MobileUseException> { cancellation.remainingMs() }.code,
        )
    }
}
