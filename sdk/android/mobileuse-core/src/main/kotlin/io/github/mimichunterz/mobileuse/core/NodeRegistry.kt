package io.github.mimichunterz.mobileuse.core

import java.lang.ref.WeakReference

/**
 * Snapshot-local node numbering. A new snapshot clears every mapping and restarts at 1; within a
 * snapshot the same object (matched by identity, never `equals()`) keeps its number and newly seen
 * objects get the next one. Both directions hold weak references only, so the registry never keeps
 * a view alive. mused maps these local ids to the global `@ref` numbers shown to agents.
 *
 * Not thread-safe: call from the main thread only.
 */
public class NodeRegistry {
    private class IdentityKey(target: Any) : WeakReference<Any>(target) {
        private val hash = System.identityHashCode(target)

        override fun hashCode(): Int = hash

        override fun equals(other: Any?): Boolean {
            if (this === other) return true
            if (other !is IdentityKey) return false
            val mine = get() ?: return false
            return mine === other.get()
        }
    }

    private val idToObject = HashMap<Int, WeakReference<Any>>()
    private val objectToId = HashMap<IdentityKey, Int>()
    /** Keeps lightweight virtual handles alive and deduplicated by stable key within a snapshot. */
    private data class VirtualKey(val provider: String, val host: IdentityKey, val local: Any)
    private val virtualHandlesByKey = HashMap<VirtualKey, NodeHandle>()
    private var nextId = 1

    public var hasSnapshot: Boolean = false
        private set

    @Volatile
    public var generation: Long = 0
        private set

    public fun beginSnapshot() {
        generation++
        idToObject.clear()
        objectToId.clear()
        virtualHandlesByKey.clear()
        nextId = 1
        hasSnapshot = true
    }

    /** Returns the object's number in the current snapshot, assigning the next one if unseen. */
    public fun idFor(target: Any): Int {
        if (!hasSnapshot) beginSnapshot()
        val key = IdentityKey(target)
        objectToId[key]?.let { return it }
        val assigned = nextId++
        objectToId[key] = assigned
        idToObject[assigned] = WeakReference(target)
        return assigned
    }

    public val maxIssuedId: Int get() = nextId - 1

    public fun idForVirtual(provider: String, host: Any, localKey: String, handleFactory: () -> NodeHandle): Int =
        registerVirtual(VirtualKey(provider, IdentityKey(host), localKey), handleFactory)

    public fun idForAdapterChild(host: Any, child: Any, handleFactory: () -> NodeHandle): Int =
        registerVirtual(VirtualKey("adapter", IdentityKey(host), IdentityKey(child)), handleFactory)

    private fun registerVirtual(virtualKey: VirtualKey, handleFactory: () -> NodeHandle): Int {
        if (!hasSnapshot) beginSnapshot()
        val handle = virtualHandlesByKey.getOrPut(virtualKey, handleFactory)
        return idFor(handle)
    }

    /** Returns the object's existing number in the current snapshot without assigning a new one. */
    public fun existingIdFor(target: Any): Int? {
        if (!hasSnapshot) return null
        return objectToId[IdentityKey(target)]
    }

    /** Returns the object numbered [id] in the current snapshot, or null if unknown or collected. */
    public fun resolve(id: Int): Any? = idToObject[id]?.get()
}
