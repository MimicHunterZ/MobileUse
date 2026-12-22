package io.github.mimichunterz.mobileuse.core

import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import java.lang.ref.WeakReference
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlin.test.assertSame

class NodeRegistryTest {
    private data class Node(val name: String)

    private class Handle(host: Any) : NodeHandle {
        private val hostRef = WeakReference(host)
        override val target: Any? get() = hostRef.get()
        override fun isAlive() = target != null
    }

    @Test
    fun numbersFollowObjectIdentityAcrossReorderingAndTemporaryRemoval() {
        val first = NodeRegistry()
        val a = Node("same")
        val b = Node("same")
        assertEquals(1, first.idFor(a))
        assertEquals(2, first.idFor(b))
        assertEquals(1, first.idFor(a))
        val hidden = NodeRegistry(first.bindings())
        assertNull(hidden.existingIdFor(a))
        assertSame(a, hidden.resolve(1))
        assertEquals(2, hidden.idFor(b))
        assertEquals(3, hidden.idFor(Node("same")))
        val restored = NodeRegistry(hidden.bindings())
        assertEquals(1, restored.idFor(a))
        assertEquals(2, restored.idFor(b))
        assertEquals(4, restored.idFor(Node("same")))
    }

    @Test
    fun virtualRootsRequireBothOriginalHostAndLayout() {
        val host = Node("host")
        val other = Node("host")
        val layout = Node("layout")
        fun NodeRegistry.root(view: Node, child: Node) =
            idForVirtualObject("compose", view, child, null, true) { Handle(child) }
        val first = NodeRegistry()
        assertEquals(1, first.root(host, layout))
        assertEquals(1, first.existingIdFor(host))
        val next = NodeRegistry(first.bindings())
        assertNull(next.existingIdFor(host))
        assertEquals(1, next.root(host, layout))
        assertEquals(2, next.root(other, layout))
        val replaced = NodeRegistry(next.bindings())
        assertEquals(3, replaced.root(host, Node("layout")))
        assertEquals(3, replaced.existingIdFor(host))
        assertNull(replaced.resolve(1))
    }

    @Test
    fun virtualBindingsKeepOnlyLiveKeysAndUseCurrentSourceHandles() {
        val host = Node("host")
        val other = Node("host")
        val first = NodeRegistry()
        val old = Handle(host)
        assertEquals(1, first.idForVirtual("flutter", host, "a") { old })
        assertEquals(2, first.idForVirtual("flutter", host, "b") { Handle(host) })
        assertEquals(3, first.idForVirtual("flutter", other, "b") { Handle(other) })
        assertSame(old, first.resolve(1))
        val next = NodeRegistry(first.bindings())
        assertNull(next.resolve(1))
        next.retainVirtualKeys("flutter", host, setOf("a"))
        next.requireKnown(1)
        next.requireKnown(3)
        assertEquals(ErrorCode.STALE_REF, assertFailsWith<MobileUseException> { next.requireKnown(2) }.code)
        val current = Handle(host)
        assertEquals(1, next.idForVirtual("flutter", host, "a") { current })
        assertSame(current, next.resolve(1))
        val later = NodeRegistry(next.bindings())
        assertEquals(4, later.idForVirtual("flutter", host, "b") { Handle(host) })
        assertEquals(ErrorCode.STALE_REF, assertFailsWith<MobileUseException> { later.requireKnown(4) }.code)
    }

    @Test
    fun releasedInstancesAreRemovedWithoutRecyclingTheirNumbers() {
        val host = Node("host")
        val child = Node("item")
        val first = NodeRegistry()
        first.idForVirtualObject("adapter", host, child, null, false) { Handle(child) }
        val published = first.bindings()
        published.keys.getValue(1).instance!!.clear()
        val next = NodeRegistry(published)
        assertNull(next.resolve(1))
        assertEquals(ErrorCode.STALE_REF, assertFailsWith<MobileUseException> { next.requireKnown(1) }.code)
        assertEquals(2, next.idForVirtualObject("adapter", host, child, null, false) { Handle(child) })
        assertEquals(setOf(2), next.bindings().keys.keys)
    }

    private class WeakHandle(host: Any, val tag: String) : WeakEvalHandle {
        private val hostRef = WeakReference(host)
        override val target: Any? get() = hostRef.get()
        override fun isAlive() = target != null
    }

    @Test
    fun virtualEvalHandlesPersistAcrossBindingsUpdateOnRecaptureAndClearOnEviction() {
        val host = Node("host")
        val first = NodeRegistry()
        val initialEval = WeakHandle(host, "v1")
        val id = first.idForVirtual("flutter", host, "iso:0:42", initialEval) { Handle(host) }
        assertEquals(1, id)

        val published = first.bindings()
        val next = NodeRegistry(published)
        assertSame(initialEval, next.evalHandle(id))

        val refreshedEval = WeakHandle(host, "v2")
        assertEquals(id, next.idForVirtual("flutter", host, "iso:0:42", refreshedEval) { Handle(host) })
        assertSame(initialEval, published.evalHandle(id))
        assertSame(initialEval, NodeRegistry(published).evalHandle(id))
        val afterRefresh = NodeRegistry(next.bindings())
        assertSame(refreshedEval, afterRefresh.evalHandle(id))

        afterRefresh.retainVirtualKeys("flutter", host, emptySet())
        assertEquals(ErrorCode.STALE_REF, assertFailsWith<MobileUseException> { afterRefresh.evalHandle(id) }.code)
    }

    @Test
    fun idForVirtualDefaultEvalHandleDefaultsNewToNullAndPreservesExisting() {
        val host = Node("host")
        val first = NodeRegistry()
        val defaultId = first.idForVirtual("flutter", host, "iso:0:1") { Handle(host) }
        val explicitEval = WeakHandle(host, "explicit")
        val explicitId = first.idForVirtual("flutter", host, "iso:0:2", explicitEval) { Handle(host) }

        val second = NodeRegistry(first.bindings())
        assertNull(second.evalHandle(defaultId))
        assertSame(explicitEval, second.evalHandle(explicitId))

        assertEquals(explicitId, second.idForVirtual("flutter", host, "iso:0:2") { Handle(host) })
        val third = NodeRegistry(second.bindings())
        assertSame(explicitEval, third.evalHandle(explicitId))
    }

    @Test
    fun refusesToWrapPositiveIds() {
        val registry = NodeRegistry(NodeBindings(emptyMap(), Int.MAX_VALUE - 1))
        val last = Any()
        assertEquals(Int.MAX_VALUE, registry.idFor(last))
        assertEquals(ErrorCode.INTERNAL, assertFailsWith<MobileUseException> { registry.idFor(Any()) }.code)
        assertEquals(Int.MAX_VALUE, registry.idFor(last))
    }
}
