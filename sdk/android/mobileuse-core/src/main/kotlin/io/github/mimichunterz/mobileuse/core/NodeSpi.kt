package io.github.mimichunterz.mobileuse.core

import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.JsonValue
import io.github.mimichunterz.mobileuse.protocol.RawNode
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext

class SnapshotContext(
    val registry: NodeRegistry,
    val includeHidden: Boolean,
    val trace: PerformanceTrace?,
    private val isCallerActive: () -> Boolean,
) {
    constructor(
        registry: NodeRegistry,
        includeHidden: Boolean,
        isCallerActive: () -> Boolean,
    ) : this(registry, includeHidden, null, isCallerActive)
    private val generation = registry.generation
    private val pending = mutableListOf<suspend () -> () -> Unit>()

    fun isActive(): Boolean =
        generation == registry.generation && isCallerActive()

    fun checkActive(message: String) {
        if (!isActive()) throw MobileUseException(ErrorCode.TIMEOUT, message)
    }

    private suspend fun ensureCaptureActive() {
        currentCoroutineContext().ensureActive()
        checkActive("Capture cancelled")
    }

    fun <T> defer(
        fetch: suspend () -> T,
        merge: (T) -> Unit,
    ) {
        pending.add {
            val value = fetch()
            val applyMerge: () -> Unit = { merge(value) }
            applyMerge
        }
    }

    fun <R, T> deferReply(
        send: ((Result<R>) -> Unit) -> Unit,
        decode: (R) -> T,
        merge: (T) -> Unit,
    ) {
        val reply = CompletableDeferred<R>()
        send { result ->
            result.fold(
                onSuccess = { reply.complete(it) },
                onFailure = { reply.completeExceptionally(it) },
            )
        }
        defer(
            fetch = {
                val raw = reply.await()
                withContext(Dispatchers.Default) {
                    ensureCaptureActive()
                    decode(raw)
                }
            },
            merge = merge,
        )
    }

    suspend fun drainPending(): Int? =
        drainPending { block -> MainThread.run(block) }

    internal suspend fun drainPending(
        runOnMain: suspend (() -> Unit) -> Unit,
    ): Int? {
        var maxIssuedId: Int? = null
        try {
            while (pending.isNotEmpty()) {
                ensureCaptureActive()
                val batch = pending.toList()
                pending.clear()
                trace?.recordDeferredRound(batch.size)
                val fetchStart = trace?.now() ?: 0L
                val merges = coroutineScope {
                    batch.map { task ->
                        async {
                            ensureCaptureActive()
                            task()
                        }
                    }.awaitAll()
                }
                trace?.addDeferredFetch(trace.elapsedSince(fetchStart))
                val mergeDispatchedAt = trace?.now() ?: 0L
                runOnMain {
                    val mergeStart = trace?.now() ?: 0L
                    trace?.addDeferredMainWait(trace.elapsedBetween(mergeDispatchedAt, mergeStart))
                    try {
                        for (merge in merges) {
                            checkActive("Capture superseded")
                            merge()
                        }
                        maxIssuedId = registry.maxIssuedId
                    } finally {
                        trace?.addDeferredMerge(trace.elapsedSince(mergeStart))
                    }
                }
            }
        } finally {
            pending.clear()
        }
        return maxIssuedId
    }
}

interface NodeHandle {
    fun isAlive(): Boolean
    val target: Any?
}

interface NodeProvider {
    val id: String
    val priority: Int
    fun claims(host: Any): Boolean
    fun snapshot(mount: Any, ctx: SnapshotContext, traversal: TraversalContext): RawNode?
}

interface NodeAdapter<T : Any> {
    val targetType: Class<T>
    fun describe(target: T, builder: NodeMetadataBuilder)
    fun children(target: T): List<Any> = emptyList()
}

class NodeMetadataBuilder {
    var role: String? = null
    var text: String? = null
    var label: String? = null
    var hint: String? = null
    var value: String? = null
    /** Overrides the default stable id (the View's resource entry name) when set. */
    var testId: String? = null
    val ext: MutableMap<String, JsonValue> = LinkedHashMap()
}
