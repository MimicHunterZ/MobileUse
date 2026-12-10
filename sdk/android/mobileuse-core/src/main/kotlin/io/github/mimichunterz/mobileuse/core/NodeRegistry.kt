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

    private class TrackedViewRef(
        val id: Int,
        view: View,
        queue: ReferenceQueue<View>,
    ) : WeakReference<View>(view, queue)

    private val nextId = AtomicInteger(1)
    private val viewRefQueue = ReferenceQueue<View>()
    private val idToView = ConcurrentHashMap<Int, TrackedViewRef>()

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

    public fun drainDeadViews() {
        while (true) {
            val dead = viewRefQueue.poll() as? TrackedViewRef ?: break
            idToView.remove(dead.id, dead)
        }
    }
}
