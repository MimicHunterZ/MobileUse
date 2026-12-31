package io.github.mimichunterz.mobileuse.core

import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking

class SnapshotContextTest {
    @Test
    fun stopsWhenCallerBecomesInactive() {
        val registry = NodeRegistry()
        var callerActive = true
        val ctx = SnapshotContext(registry, true) { callerActive }
        assertTrue(ctx.isActive())

        callerActive = false
        assertFalse(ctx.isActive())
        assertEquals(ErrorCode.TIMEOUT, assertFailsWith<MobileUseException> { ctx.checkActive("Capture cancelled") }.code)

        callerActive = true
        assertTrue(ctx.isActive())
    }

    @Test
    fun mergesInRegistrationOrderAndDrainsNestedBatches() = runBlocking {
        val registry = NodeRegistry()
        val ctx = SnapshotContext(registry, true) { true }
        val secondFetched = CompletableDeferred<Unit>()
        val merged = mutableListOf<String>()

        ctx.defer(
            fetch = {
                // Force first task to finish strictly after second task has completed.
                secondFetched.await()
                "first"
            },
            merge = { value ->
                merged.add(value)
                ctx.defer(fetch = { "nested" }, merge = { merged.add(it) })
            },
        )
        ctx.defer(
            fetch = {
                secondFetched.complete(Unit)
                "second"
            },
            merge = { value ->
                merged.add(value)
            },
        )

        val maxId = ctx.drainPendingOn(runOnMain = { it() }) {
            merged.add("ready")
            registry.idFor(merged)
        }

        assertEquals(listOf("first", "second", "nested", "ready"), merged)
        assertEquals(1, maxId)
    }

    @Test
    fun failsFastAndCancelsSlowSiblingWithoutWrappingMobileUseException() = runBlocking {
        val registry = NodeRegistry()
        val ctx = SnapshotContext(registry, true) { true }
        val slowStarted = CompletableDeferred<Unit>()
        val slowCancelled = AtomicBoolean(false)

        ctx.defer(
            fetch = {
                slowStarted.complete(Unit)
                try {
                    awaitCancellation()
                } catch (e: CancellationException) {
                    slowCancelled.set(true)
                    throw e
                }
            },
            merge = {},
        )
        ctx.defer(
            fetch = {
                slowStarted.await()
                throw MobileUseException(ErrorCode.NOT_FOUND, "engine failed")
            },
            merge = {},
        )

        val err = assertFailsWith<MobileUseException> {
            ctx.drainPendingOn(runOnMain = { it() }) { error("Failed capture was published") }
        }
        assertEquals(ErrorCode.NOT_FOUND, err.code)
        assertEquals("engine failed", err.message)
        assertTrue(slowCancelled.get())
    }

    @Test
    fun siblingFailureStopsDecodingBeforeMerge() = runBlocking {
        val registry = NodeRegistry()
        val ctx = SnapshotContext(registry, true) { true }
        val started = CompletableDeferred<Unit>()
        val stopped = AtomicBoolean(false)
        ctx.deferReply<String, Unit>(
            send = { it(Result.success("ready")) },
            decode = { _, checkActive ->
                started.complete(Unit)
                try {
                    val start = System.nanoTime()
                    while (System.nanoTime() - start < 5_000_000_000L) {
                        checkActive()
                        Thread.yield()
                    }
                    error("Decoder did not observe sibling cancellation")
                } finally {
                    stopped.set(true)
                }
            },
            merge = { error("Cancelled decode was merged") },
        )
        ctx.defer(
            fetch = {
                started.await()
                throw MobileUseException(ErrorCode.NOT_FOUND, "engine failed")
            },
            merge = { error("Failed sibling was merged") },
        )
        val error = assertFailsWith<MobileUseException> { ctx.drainPendingOn(runOnMain = { it() }) }
        assertEquals(ErrorCode.NOT_FOUND, error.code)
        assertTrue(stopped.get())
    }

    @Test
    fun firstReplyWinsForNullAndFailureWithoutPublishingFailedMerges() = runBlocking {
        val ctx = SnapshotContext(NodeRegistry(), true) { true }
        val decoded = mutableListOf<String?>()
        ctx.deferReply<String?, String?>(
            send = { reply ->
                reply(Result.success(null))
                reply(Result.failure(IllegalStateException("late")))
            },
            decode = { value, _ -> value },
            merge = { decoded.add(it) },
        )
        ctx.drainPendingOn { it() }
        assertEquals(listOf<String?>(null), decoded)

        ctx.deferReply<String, String>(
            send = { reply ->
                reply(Result.failure(MobileUseException(ErrorCode.NOT_FOUND, "lost")))
                reply(Result.success("late"))
            },
            decode = { _, _ -> error("Failed reply was decoded") },
            merge = { error("Failed reply was merged") },
        )
        val failure = assertFailsWith<MobileUseException> { ctx.drainPendingOn { it() } }
        assertEquals(ErrorCode.NOT_FOUND, failure.code)
        assertFalse(ctx.hasPending)
    }

    @Test
    fun lateReplyAfterCancellationDoesNotTriggerDecodeOrMerge() = runBlocking {
        val registry = NodeRegistry()
        val active = AtomicBoolean(true)
        val ctx = SnapshotContext(registry, true) { active.get() }
        var deliverReply: ((Result<String>) -> Unit)? = null
        val batchRunning = CompletableDeferred<Unit>()
        val decodeCalls = AtomicInteger(0)
        val mergeCalls = AtomicInteger(0)

        ctx.defer(
            fetch = {
                batchRunning.complete(Unit)
                awaitCancellation()
            },
            merge = {},
        )
        ctx.deferReply(
            send = { onResult -> deliverReply = onResult },
            decode = { raw, _ ->
                decodeCalls.incrementAndGet()
                raw.length
            },
            merge = { mergeCalls.incrementAndGet() },
        )

        val job = launch {
            ctx.drainPendingOn(runOnMain = { it() })
        }
        batchRunning.await()
        active.set(false)
        job.cancel()
        job.join()

        deliverReply?.invoke(Result.success("late-payload"))

        assertEquals(0, decodeCalls.get())
        assertEquals(0, mergeCalls.get())
    }
}
