package io.github.mimichunterz.mobileuse.core

import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import java.lang.ref.WeakReference

internal class IdentityKey(target: Any) : WeakReference<Any>(target) {
    private val hash = System.identityHashCode(target)

    override fun hashCode(): Int = hash

    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (other !is IdentityKey) return false
        val mine = get() ?: return false
        return mine === other.get()
    }
}

internal data class NodeKey(
    val host: IdentityKey,
    val provider: String?,
    val instance: IdentityKey?,
    val local: String?,
) {
    val released: Boolean get() = host.get() == null || (instance != null && instance.get() == null)
    var evalHandle: WeakEvalHandle? = null
}

class NodeBindings internal constructor(
    internal val keys: Map<Int, NodeKey>,
    internal val maxId: Int,
) {
    companion object {
        val EMPTY: NodeBindings = NodeBindings(emptyMap(), 0)
    }
}

class NodeRegistry(previous: NodeBindings = NodeBindings.EMPTY) {

    private val previousMax = previous.maxId
    private val keys = HashMap<Int, NodeKey>()
    private val ids = HashMap<NodeKey, Int>()
    private val currentRoots = HashMap<IdentityKey, Int>()
    private val handles = HashMap<Int, NodeHandle>()

    var maxIssuedId: Int = previousMax
        private set

    init {
        for ((id, key) in previous.keys) {
            if (key.released) continue
            keys[id] = key
            ids[key] = id
        }
    }

    // Capture-specific handles may own a framework source table and stay out of bindings.
    fun bindings(): NodeBindings = NodeBindings(keys.toMap(), maxIssuedId)

    val currentSize: Int get() = currentRoots.size + handles.size

    private fun assign(key: NodeKey): Int = ids.getOrPut(key) {
        if (maxIssuedId == Int.MAX_VALUE) {
            throw MobileUseException(ErrorCode.INTERNAL, "Node id space exhausted")
        }
        val id = ++maxIssuedId
        keys[id] = key
        id
    }

    fun idFor(target: Any): Int {
        val host = IdentityKey(target)
        return currentRoots.getOrPut(host) { assign(NodeKey(host, null, null, null)) }
    }

    fun idForVirtual(provider: String, host: Any, localKey: String, handleFactory: () -> NodeHandle): Int =
        register(NodeKey(IdentityKey(host), provider, null, localKey), handleFactory)

    fun idForVirtual(
        provider: String,
        host: Any,
        localKey: String,
        evalHandle: WeakEvalHandle,
        handleFactory: () -> NodeHandle,
    ): Int {
        val id = register(NodeKey(IdentityKey(host), provider, null, localKey), handleFactory)
        val entry = keys.getValue(id)
        entry.evalHandle = evalHandle
        return id
    }

    fun idForVirtualObject(
        provider: String,
        host: Any,
        instance: Any,
        localKey: String?,
        isRoot: Boolean,
        handleFactory: () -> NodeHandle,
    ): Int {
        val key = NodeKey(IdentityKey(host), provider, IdentityKey(instance), localKey)
        val id = register(key, handleFactory)
        val handle = handles[id]
        if (handle is WeakEvalHandle) {
            key.evalHandle = handle
            keys[id] = key
        }
        if (isRoot) currentRoots[key.host] = id
        return id
    }

    private fun register(key: NodeKey, handleFactory: () -> NodeHandle): Int {
        val id = assign(key)
        handles.getOrPut(id, handleFactory)
        return id
    }

    fun retainVirtualKeys(provider: String, host: Any, localKeys: Set<String>) {
        val entries = keys.iterator()
        while (entries.hasNext()) {
            val (id, key) = entries.next()
            if (key.provider != provider || key.host.get() !== host || key.instance != null || key.local in localKeys) continue
            entries.remove()
            ids.remove(key)
            handles.remove(id)
        }
    }

    fun existingIdFor(target: Any): Int? = currentRoots[IdentityKey(target)]

    fun requireKnown(id: Int) {
        if (id > previousMax || keys[id]?.released != false) {
            throw MobileUseException(ErrorCode.STALE_REF, "Node was released or is unknown to this session")
        }
    }

    fun isVirtual(id: Int): Boolean = keys[id]?.provider != null

    fun evalHandle(id: Int): WeakEvalHandle? {
        requireKnown(id)
        return keys[id]?.evalHandle
    }

    fun resolve(id: Int): Any? {
        val key = keys[id] ?: return null
        if (key.released) return null
        return if (key.provider == null) key.host.get() else handles[id]
    }
}
