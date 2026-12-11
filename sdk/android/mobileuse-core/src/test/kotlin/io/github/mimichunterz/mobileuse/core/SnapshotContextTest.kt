package io.github.mimichunterz.mobileuse.core

import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class SnapshotContextTest {
    @Test
    fun withinBudgetReturnsTrueAndNotTruncated() {
        val ctx = SnapshotContext(
            registry = NodeRegistry(),
            includeHidden = true,
            budgetMs = 5_000L,
        )
        assertTrue(ctx.checkBudget())
        assertFalse(ctx.truncated)
    }

    @Test
    fun expiredBudgetSetsTruncated() {
        val ctx = SnapshotContext(
            registry = NodeRegistry(),
            includeHidden = true,
            budgetMs = -1L,
        )
        assertFalse(ctx.checkBudget())
        assertTrue(ctx.truncated)
    }

    @Test
    fun cancelledRequestStopsWithoutMarkingTruncated() {
        val cancellation = RequestCancellation()
        val ctx = SnapshotContext(
            registry = NodeRegistry(),
            includeHidden = true,
            budgetMs = 5_000L,
            cancellation = cancellation,
        )
        assertTrue(ctx.checkBudget())
        assertFalse(ctx.truncated)

        cancellation.cancel()
        assertFalse(ctx.checkBudget())
        assertFalse(ctx.truncated)
    }

    @Test
    fun preCancelledRequestDoesNotMarkTruncatedEvenWhenBudgetExpired() {
        val cancellation = RequestCancellation()
        cancellation.cancel()
        val ctx = SnapshotContext(
            registry = NodeRegistry(),
            includeHidden = false,
            budgetMs = -1L,
            cancellation = cancellation,
        )
        assertFalse(ctx.checkBudget())
        assertFalse(ctx.truncated)
    }
}
