package io.github.mimichunterz.mobileuse.core

import android.os.Handler
import android.os.Looper
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

object MainThread {
    private const val POLL_INTERVAL_MS = 25L
    private val mainHandler = Handler(Looper.getMainLooper())

    fun <T> runBlocking(
        cancellation: RequestCancellation,
        block: (abandoned: () -> Boolean) -> T,
    ): T {
        cancellation.checkActive()
        if (Looper.myLooper() === Looper.getMainLooper()) {
            return block { cancellation.isCancelled }
        }
        val latch = CountDownLatch(1)
        val resultRef = AtomicReference<T>()
        val errorRef = AtomicReference<Throwable>()
        // Set on timeout or cancellation so a block that has not started yet is skipped instead of running late.
        val abandoned = AtomicBoolean(false)

        mainHandler.post {
            if (abandoned.get() || cancellation.isCancelled) return@post
            try {
                resultRef.set(block { abandoned.get() || cancellation.isCancelled })
            } catch (t: Throwable) {
                errorRef.set(t)
            } finally {
                latch.countDown()
            }
        }

        try {
            while (!latch.await(minOf(cancellation.remainingMs(), POLL_INTERVAL_MS), TimeUnit.MILLISECONDS)) {
                // Re-check cancellation and remaining budget every 25 ms.
            }
        } catch (e: MobileUseException) {
            abandoned.set(true)
            throw e
        }
        errorRef.get()?.let { err ->
            if (err is MobileUseException) throw err
            throw RuntimeException("Main thread execution failed: ${err.message}", err)
        }
        return resultRef.get()
    }
}
