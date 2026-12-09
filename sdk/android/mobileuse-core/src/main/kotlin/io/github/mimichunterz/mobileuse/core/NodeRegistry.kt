package io.github.mimichunterz.mobileuse.core

import android.view.View
import java.lang.ref.ReferenceQueue
import java.lang.ref.WeakReference
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

/**
 * Assigns monotonically increasing integer IDs (rendered as @1, @2...) directly on View instances
 * via `View.setTag(R.id.mobileuse_ref, RefRecord)` to isolate by object identity and allow GC.
 */
public class NodeRegistry {
    private data class RefRecord(val id: Int, val reuseEpoch: Int)
    public data class VirtualKey(val providerId: String, val localKey: String)

    private class TrackedViewRef(
        val id: Int,
        view: View,
        queue: ReferenceQueue<View>,
    ) : WeakReference<View>(view, queue)

    private val nextId = AtomicInteger(1)
    private val viewRefQueue = ReferenceQueue<View>()
    private val idToView = ConcurrentHashMap<Int, TrackedViewRef>()
    private val virtualKeyToId = ConcurrentHashMap<VirtualKey, Int>()
    private val idToVirtualKey = ConcurrentHashMap<Int, VirtualKey>()

    public fun idForView(view: View, reuseEpoch: Int = 0): Int {
        drainDeadViews()
        val existing = view.getTag(R.id.mobileuse_ref) as? RefRecord
        if (existing != null && existing.reuseEpoch == reuseEpoch) {
            // Re-ensure reverse entry exists if previously pruned
            val currentRef = idToView[existing.id]?.get()
            if (currentRef === view) {
                return existing.id
            }
        }
        if (existing != null) {
            idToView.remove(existing.id)
        }
        val assigned = nextId.getAndIncrement()
        view.setTag(R.id.mobileuse_ref, RefRecord(assigned, reuseEpoch))
        idToView[assigned] = TrackedViewRef(assigned, view, viewRefQueue)
        return assigned
    }

    public fun invalidateView(view: View) {
        val existing = view.getTag(R.id.mobileuse_ref) as? RefRecord ?: return
        view.setTag(R.id.mobileuse_ref, null)
        idToView.remove(existing.id)
    }

    public fun resolveView(id: Int): View? {
        drainDeadViews()
        val view = idToView[id]?.get() ?: return null
        val record = view.getTag(R.id.mobileuse_ref) as? RefRecord
        if (record == null || record.id != id) {
            idToView.remove(id)
            return null
        }
        return view
    }

    public fun idForVirtual(providerId: String, localKey: String): Int {
        val key = VirtualKey(providerId, localKey)
        return virtualKeyToId.computeIfAbsent(key) {
            val id = nextId.getAndIncrement()
            idToVirtualKey[id] = key
            id
        }
    }

    public fun resolveVirtual(id: Int): VirtualKey? = idToVirtualKey[id]

    public fun invalidateVirtual(id: Int) {
        val key = idToVirtualKey.remove(id) ?: return
        virtualKeyToId.remove(key)
    }

    public fun drainDeadViews() {
        while (true) {
            val dead = viewRefQueue.poll() as? TrackedViewRef ?: break
            idToView.remove(dead.id, dead)
        }
    }
}
