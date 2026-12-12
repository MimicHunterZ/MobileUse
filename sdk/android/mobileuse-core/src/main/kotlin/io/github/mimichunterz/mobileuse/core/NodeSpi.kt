package io.github.mimichunterz.mobileuse.core

import io.github.mimichunterz.mobileuse.protocol.JsonValue
import io.github.mimichunterz.mobileuse.protocol.RawNode
import java.util.concurrent.CompletableFuture

public class SnapshotContext(
    public val registry: NodeRegistry,
    public val includeHidden: Boolean,
    private val cancellation: RequestCancellation,
    private val abandoned: () -> Boolean,
) {
    private val generation = registry.generation
    private val pending = mutableListOf<CompletableFuture<() -> Unit>>()

    public fun isActive(): Boolean =
        generation == registry.generation && !abandoned() && !cancellation.isCancelled

    public fun <T> defer(reply: CompletableFuture<T>, merge: (T) -> Unit) {
        pending.add(reply.thenApply { value -> { merge(value) } })
    }

    public fun takePending(): List<CompletableFuture<() -> Unit>> =
        pending.toList().also { pending.clear() }
}

public interface NodeHandle {
    public fun isAlive(): Boolean
    public val target: Any?
}

public interface NodeProvider {
    public val id: String
    public val priority: Int
    public fun claims(host: Any): Boolean
    public fun snapshot(mount: Any, ctx: SnapshotContext, traversal: TraversalContext): RawNode?
}

public interface NodeAdapter<T : Any> {
    public val targetType: Class<T>
    public fun describe(target: T, builder: NodeMetadataBuilder)
    public fun children(target: T): List<Any> = emptyList()
}

public class NodeMetadataBuilder {
    public var role: String? = null
    public var text: String? = null
    public var label: String? = null
    public var hint: String? = null
    public var value: String? = null
    /** Overrides the default stable id (the View's resource entry name) when set. */
    public var testId: String? = null
    public val ext: MutableMap<String, JsonValue> = LinkedHashMap()
}
