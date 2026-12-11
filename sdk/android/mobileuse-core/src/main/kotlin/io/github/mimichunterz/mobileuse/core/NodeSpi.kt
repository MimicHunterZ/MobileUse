package io.github.mimichunterz.mobileuse.core

import io.github.mimichunterz.mobileuse.protocol.JsonValue
import io.github.mimichunterz.mobileuse.protocol.RawNode

public class SnapshotContext(
    public val registry: NodeRegistry,
    public val includeHidden: Boolean,
    public val budgetMs: Long = 150L,
    public val cancellation: RequestCancellation? = null,
) {
    private val deadlineNanos: Long = System.nanoTime() + budgetMs * 1_000_000L
    public var truncated: Boolean = false
        private set

    public fun checkBudget(): Boolean {
        if (cancellation?.isCancelled == true) {
            return false
        }
        if (System.nanoTime() >= deadlineNanos) {
            truncated = true
            return false
        }
        return true
    }
}

public interface NodeHandle {
    public fun describe(): RawNode
    public val target: Any?
}

public interface NodeProvider {
    public val id: String
    public val priority: Int
    public fun claims(host: Any): Boolean
    public fun snapshot(mount: Any, ctx: SnapshotContext): RawNode?
    public fun resolve(localKey: String): NodeHandle?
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
