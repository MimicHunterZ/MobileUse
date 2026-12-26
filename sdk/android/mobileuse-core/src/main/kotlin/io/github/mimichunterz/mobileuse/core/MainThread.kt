package io.github.mimichunterz.mobileuse.core

import android.view.Choreographer
import kotlin.coroutines.resume
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext

object MainThread {
    suspend fun <T> run(block: () -> T): T = runSuspending { block() }

    suspend fun <T> runSuspending(block: suspend () -> T): T =
        withContext(Dispatchers.Main.immediate) { block() }

    suspend fun awaitInputFrames(checkActive: () -> Unit) {
        withContext(Dispatchers.Main.immediate) {
            val choreographer = Choreographer.getInstance()
            // Frame callbacks run before layout. The second callback follows the first traversal.
            repeat(2) {
                checkActive()
                suspendCancellableCoroutine { continuation ->
                    val callback = Choreographer.FrameCallback { continuation.resume(Unit) }
                    choreographer.postFrameCallback(callback)
                    continuation.invokeOnCancellation { choreographer.removeFrameCallback(callback) }
                }
            }
        }
    }
}
