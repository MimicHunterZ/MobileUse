package io.github.mimichunterz.mobileuse.core

import io.github.mimichunterz.mobileuse.protocol.JsonValue
import io.github.mimichunterz.mobileuse.protocol.RawNode
import java.util.concurrent.CompletableFuture

class SnapshotContext(
    val registry: NodeRegistry,
    val includeHidden: Boolean,
    private val cancellation: RequestCancellation,
    private val abandoned: () -> Boolean,
) {
    private val generation = registry.generation
    private val pending = mutableListOf<CompletableFuture<() -> Unit>>()

    fun isActive(): Boolean =
        generation == registry.generation && !abandoned() && !cancellation.isCancelled

    fun <T> defer(reply: CompletableFuture<T>, merge: (T) -> Unit) {
        pending.add(reply.thenApply { value -> { merge(value) } })
    }

    fun takePending(): List<CompletableFuture<() -> Unit>> =
        pending.toList().also { pending.clear() }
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
