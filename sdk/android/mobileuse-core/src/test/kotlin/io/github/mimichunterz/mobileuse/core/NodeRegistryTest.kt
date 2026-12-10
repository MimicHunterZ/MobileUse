package io.github.mimichunterz.mobileuse.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertSame
import kotlin.test.assertTrue

class NodeRegistryTest {
    /** Equal by value but distinct by identity, to prove `equals()` is never used. */
    private data class Node(val name: String)

    @Test
    fun numbersWithinSnapshotAreStableAndIdentityBased() {
        val registry = NodeRegistry()
        assertFalse(registry.hasSnapshot)
        registry.beginSnapshot()
        val a = Node("x")
        val b = Node("x")
        assertEquals(1, registry.idFor(a))
        assertEquals(2, registry.idFor(b))
        assertEquals(1, registry.idFor(a))
        assertSame(a, registry.resolve(1))
        assertSame(b, registry.resolve(2))
        assertNull(registry.resolve(3))
        assertTrue(registry.hasSnapshot)
    }

    @Test
    fun newSnapshotRestartsAtOne() {
        val registry = NodeRegistry()
        registry.beginSnapshot()
        val a = Node("a")
        val b = Node("b")
        registry.idFor(a)
        registry.idFor(b)
        registry.beginSnapshot()
        assertNull(registry.resolve(2))
        assertEquals(1, registry.idFor(b))
        assertEquals(2, registry.idFor(a))
    }

    @Test
    fun idForWithoutSnapshotStartsOne() {
        val registry = NodeRegistry()
        assertEquals(1, registry.idFor(Node("a")))
        assertTrue(registry.hasSnapshot)
    }

    @Test
    fun idForVirtualReusesHandleWithinSnapshotAndClearsOnNewSnapshot() {
        val registry = NodeRegistry()
        registry.beginSnapshot()
        val (id1, handle1) = registry.idForVirtual("a11y:1:10") { Node("v1") }
        val (id2, handle2) = registry.idForVirtual("a11y:1:10") { Node("v1-dup") }
        assertEquals(1, id1)
        assertEquals(id1, id2)
        assertSame(handle1, handle2)
        assertSame(handle1, registry.resolve(id1))

        registry.beginSnapshot()
        val (id3, handle3) = registry.idForVirtual("a11y:1:10") { Node("v1-new") }
        assertEquals(1, id3)
        assertFalse(handle1 === handle3)
    }
}
