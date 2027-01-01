package io.github.mimichunterz.mobileuse.transport

import java.io.Closeable
import java.io.IOException
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertSame
import kotlin.test.assertTrue

class SessionListenerTest {
    @Test
    fun `stop during peer validation refuses and releases the late socket`() {
        val closed = mutableListOf<String>()
        val listener = SessionListener { closed.add("listener") }
        val accepted = Closeable { closed.add("peer") }

        listener.stop()
        assertFalse(listener.attach(accepted))
        listener.stop()
        assertFalse(listener.listening)
        assertEquals(listOf("listener", "peer"), closed)
    }

    @Test
    fun `old reader completion cannot detach its replacement`() {
        val closed = mutableListOf<String>()
        val listener = SessionListener { closed.add("listener") }
        val first = Closeable { closed.add("first") }
        val next = Closeable { closed.add("next") }
        assertTrue(listener.attach(first))
        assertTrue(listener.attach(next))
        listener.detach(first)
        assertSame(next, listener.current)
        listener.detach(next)
        listener.stop()
        assertEquals(listOf("first", "next", "listener"), closed)
    }

    @Test
    fun `stop during preemption releases the replacement once and prevents its reader from starting`() {
        val closed = mutableListOf<String>()
        val listener = SessionListener {
            closed.add("listener")
            throw IOException("already closed")
        }
        assertTrue(listener.attach(Closeable { listener.stop() }))
        val next = Closeable { closed.add("next") }
        assertFalse(listener.attach(next))
        listener.detach(next)
        assertEquals(listOf("next", "listener"), closed)
    }
}
