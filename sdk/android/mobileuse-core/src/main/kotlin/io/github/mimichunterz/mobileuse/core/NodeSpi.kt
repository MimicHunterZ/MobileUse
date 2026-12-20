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
    private val pending = mutableListOf<suspend () -> () -> Unit>()

    val hasPending: Boolean get() = pending.isNotEmpty()

    var maxLocalId: Int = 0
        private set

    fun recordMaxLocalId() {
        maxLocalId = registry.maxIssuedId
    }

    fun isActive(): Boolean = isCallerActive()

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
        decode: (R, checkActive: () -> Unit) -> T,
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
                    val context = currentCoroutineContext()
                    ensureCaptureActive()
                    decode(raw) {
                        context.ensureActive()
                        checkActive("Capture cancelled")
                    }
                }
            },
            merge = merge,
        )
    }

    suspend fun drainPending(): Int? = drainPending(onLastMerge = {})

    suspend fun drainPending(onLastMerge: () -> Unit): Int? =
        drainPendingOn({ block -> MainThread.run(block) }, onLastMerge)

    internal suspend fun drainPendingOn(runOnMain: suspend (() -> Unit) -> Unit): Int? =
        drainPendingOn(runOnMain, {})

    internal suspend fun drainPendingOn(
        runOnMain: suspend (() -> Unit) -> Unit,
        onLastMerge: () -> Unit,
    ): Int? {
        var maxIssuedId: Int? = null
        try {
            while (pending.isNotEmpty()) {
                ensureCaptureActive()
                val batch = pending.toList()
                pending.clear()
                trace?.recordDeferredRound(batch.size)
                val merges = fetchBatch(batch)
                maxIssuedId = mergeBatch(merges, runOnMain, onLastMerge)
            }
        } finally {
            pending.clear()
        }
        return maxIssuedId
    }

    private suspend fun fetchBatch(batch: List<suspend () -> () -> Unit>): List<() -> Unit> {
        val start = trace?.now() ?: 0L
        return try {
            coroutineScope {
                batch.map { task ->
                    async {
                        ensureCaptureActive()
                        task()
                    }
                }.awaitAll()
            }
        } finally {
            trace?.addDeferredFetch(trace.elapsedSince(start))
        }
    }

    private suspend fun mergeBatch(
        merges: List<() -> Unit>,
        runOnMain: suspend (() -> Unit) -> Unit,
        onLastMerge: () -> Unit,
    ): Int {
        val dispatchedAt = trace?.now() ?: 0L
        var startedAt: Long? = null
        try {
            runOnMain {
                val start = trace?.now() ?: 0L
                startedAt = start
                try {
                    for (merge in merges) {
                        checkActive("Capture superseded")
                        merge()
                    }
                    if (pending.isEmpty()) {
                        checkActive("Capture superseded")
                        onLastMerge()
                    }
                } finally {
                    recordMaxLocalId()
                    trace?.addDeferredMerge(trace.elapsedSince(start))
                }
            }
        } finally {
            trace?.addDeferredMainWait(trace.elapsedBetween(dispatchedAt, startedAt ?: trace.now()))
        }
        return maxLocalId
    }
}

interface NodeHandle {
    val evalTarget: Any? get() = null
    fun isAlive(): Boolean
    val target: Any?
}

// Session bindings may retain this handle. It must hold its host and instance weakly.
interface WeakEvalHandle : NodeHandle

interface SourceLocatedHandle : NodeHandle {
    fun locate(checkActive: () -> Unit): io.github.mimichunterz.mobileuse.protocol.UiLocateResult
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

fun RawNode.withHostMetadata(builder: NodeMetadataBuilder?): RawNode =
    if (builder == null || builder.ext.isEmpty()) this else copy(ext = builder.ext)
