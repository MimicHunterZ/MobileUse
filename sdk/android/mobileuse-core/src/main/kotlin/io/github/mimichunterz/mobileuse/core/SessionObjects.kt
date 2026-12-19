package io.github.mimichunterz.mobileuse.core

import java.lang.ref.ReferenceQueue
import java.lang.ref.WeakReference
import java.util.UUID
import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext

class SessionObjects internal constructor() : AbstractCoroutineContextElement(Key) {
    companion object Key : CoroutineContext.Key<SessionObjects>

    private class Entry(value: Any, queue: ReferenceQueue<Any>) : WeakReference<Any>(value, queue) {
        val identity = System.identityHashCode(value)
        val handle = "obj_" + UUID.randomUUID().toString().replace("-", "")
    }

    private val queue = ReferenceQueue<Any>()
    private val byHandle = HashMap<String, Entry>()
    private val byIdentity = HashMap<Int, MutableSet<Entry>>()

    @Synchronized
    fun handle(value: Any): String {
        drain()
        val entries = byIdentity.getOrPut(System.identityHashCode(value)) { mutableSetOf() }
        entries.firstOrNull { it.get() === value }?.let { return it.handle }
        val entry = Entry(value, queue)
        entries.add(entry)
        byHandle[entry.handle] = entry
        return entry.handle
    }

    @Synchronized
    fun resolve(handle: String): Any? {
        drain()
        return byHandle[handle]?.get()
    }

    private fun drain() {
        while (true) {
            val entry = queue.poll() as? Entry ?: return
            byHandle.remove(entry.handle)
            val entries = byIdentity.getValue(entry.identity)
            entries.remove(entry)
            if (entries.isEmpty()) byIdentity.remove(entry.identity)
        }
    }
}
