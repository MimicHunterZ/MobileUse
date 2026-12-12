package io.github.mimichunterz.mobileuse.core

import android.os.Handler
import android.os.Looper
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

public object MainThread {
    private val mainHandler = Handler(Looper.getMainLooper())

    public fun <T> runBlocking(timeoutMs: Long = 3_000L, block: (abandoned: () -> Boolean) -> T): T {
        if (Looper.myLooper() === Looper.getMainLooper()) {
            return block { false }
        }
        val latch = CountDownLatch(1)
        val resultRef = AtomicReference<T>()
        val errorRef = AtomicReference<Throwable>()
        // Set on timeout so a block that has not started yet is skipped instead of running late.
        val abandoned = AtomicBoolean(false)

        mainHandler.post {
            if (abandoned.get()) return@post
            try {
                resultRef.set(block(abandoned::get))
            } catch (t: Throwable) {
                errorRef.set(t)
            } finally {
                latch.countDown()
            }
        }

        if (!latch.await(timeoutMs, TimeUnit.MILLISECONDS)) {
            abandoned.set(true)
            throw MobileUseException(
                ErrorCode.TIMEOUT,
                "Main thread UI task timed out after ${timeoutMs}ms",
            )
        }
        errorRef.get()?.let { err ->
            if (err is MobileUseException) throw err
            throw RuntimeException("Main thread execution failed: ${err.message}", err)
        }
        return resultRef.get()
    }
}
