package io.github.mimichunterz.mobileuse.demo

import android.view.View
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.size
import androidx.compose.material.Text
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.node.ModifierNodeElement
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.InspectorInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.test.core.app.ActivityScenario
import io.github.mimichunterz.mobileuse.compose.ComposeProvider
import io.github.mimichunterz.mobileuse.core.NodeHandle
import io.github.mimichunterz.mobileuse.core.NodeRegistry
import io.github.mimichunterz.mobileuse.core.RectPx
import io.github.mimichunterz.mobileuse.core.SnapshotContext
import io.github.mimichunterz.mobileuse.core.TraversalContext
import io.github.mimichunterz.mobileuse.demo.debug.ComposeActivity
import io.github.mimichunterz.mobileuse.protocol.JsonObject
import io.github.mimichunterz.mobileuse.protocol.JsonString
import io.github.mimichunterz.mobileuse.protocol.NodeActionKind
import io.github.mimichunterz.mobileuse.protocol.RawNode
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

private object UnrelatedElement : ModifierNodeElement<Modifier.Node>() {
    override fun create() = object : Modifier.Node() {}
    override fun update(node: Modifier.Node) = Unit
    override fun InspectorInfo.inspectableProperties(): Unit = error("Unexpected inspector access")
    override fun equals(other: Any?) = this === other
    override fun hashCode() = System.identityHashCode(this)
}

class ComposeHandleTest {
    private fun snapshot(host: View, registry: NodeRegistry): RawNode {
        val provider = ComposeProvider()
        assertTrue(provider.claims(host))
        registry.beginSnapshot()
        val ctx = SnapshotContext(registry, true) { true }
        val screen = RectPx(0, 0, host.width, host.height)
        val traversal = TraversalContext(screen, screen, null, 1f, null, emptyList()) { _, _ ->
            error("Unexpected embedded view")
        }
        return requireNotNull(provider.snapshot(host, ctx, traversal))
    }

    @Test
    fun measuredNodeAppearsOnlyAfterPlacement() {
        val place = mutableStateOf(false)
        val measured = CountDownLatch(1)
        val placed = CountDownLatch(1)
        ActivityScenario.launch(ComposeActivity::class.java).use { scenario ->
            lateinit var view: ComposeView
            scenario.onActivity { activity ->
                view = ComposeView(activity)
                activity.setContentView(view)
                view.setContent {
                    Layout(content = { Text("Save", Modifier.testTag("save")) }) { children, constraints ->
                        val child = children.single().measure(constraints.copy(minWidth = 0, minHeight = 0))
                        layout(constraints.maxWidth, constraints.maxHeight) {
                            if (place.value) {
                                child.place(0, 0)
                                placed.countDown()
                            }
                            measured.countDown()
                        }
                    }
                }
            }
            fun containsSave() = snapshot(view.getChildAt(0), NodeRegistry())
                .children.orEmpty().any { it.testId == "save" }

            assertTrue(measured.await(5, TimeUnit.SECONDS))
            scenario.onActivity {
                assertFalse(containsSave())
                place.value = true
            }
            assertTrue(placed.await(5, TimeUnit.SECONDS))
            scenario.onActivity { assertTrue(containsSave()) }
        }
    }

    @Test
    fun removedNodeIsStaleWhileHostRemainsAttached() {
        val placed = CountDownLatch(1)
        val disposed = CountDownLatch(1)
        ActivityScenario.launch(ComposeActivity::class.java).use { scenario ->
            lateinit var view: ComposeView
            lateinit var host: View
            lateinit var handle: NodeHandle
            scenario.onActivity { activity ->
                view = ComposeView(activity)
                activity.setContentView(view)
                view.setContent {
                    DisposableEffect(Unit) { onDispose { disposed.countDown() } }
                    Text("Original", Modifier.testTag("original").onGloballyPositioned { placed.countDown() })
                }
            }
            assertTrue(placed.await(5, TimeUnit.SECONDS))
            scenario.onActivity {
                host = view.getChildAt(0)
                val registry = NodeRegistry()
                val tree = snapshot(host, registry)
                val id = requireNotNull(tree.children).single { it.testId == "original" }.id
                handle = registry.resolve(id) as NodeHandle
                assertTrue(handle.isAlive())
                view.setContent {}
            }
            assertTrue(disposed.await(5, TimeUnit.SECONDS))
            scenario.onActivity {
                assertTrue(host.isAttachedToWindow)
                assertFalse(handle.isAlive())
            }
        }
    }

    @OptIn(ExperimentalFoundationApi::class)
    @Test
    fun capturesGesturesWithoutMovingNestedSemanticsToTheRoot() {
        val placed = CountDownLatch(1)
        ActivityScenario.launch(ComposeActivity::class.java).use { scenario ->
            lateinit var view: ComposeView
            scenario.onActivity { activity ->
                view = ComposeView(activity)
                activity.setContentView(view)
                view.setContent {
                    Column(Modifier.onGloballyPositioned { placed.countDown() }) {
                        Box(Modifier.size(96.dp).draggable(rememberDraggableState {}, Orientation.Horizontal)) {
                            Text("Nested", Modifier.testTag("nested"))
                        }
                        Text("Double", Modifier.combinedClickable(onDoubleClick = {}, onClick = {}))
                        Text("Single", Modifier.combinedClickable(onDoubleClick = {}, onClick = {}).combinedClickable(onClick = {}))
                        Text("Disabled", Modifier.combinedClickable(enabled = false, onDoubleClick = {}, onClick = {}))
                        Box(Modifier.size(96.dp).draggable(rememberDraggableState {}, Orientation.Vertical, enabled = false))
                    }
                }
            }
            assertTrue(placed.await(5, TimeUnit.SECONDS))
            scenario.onActivity {
                val registry = NodeRegistry()
                val nodes = requireNotNull(snapshot(view.getChildAt(0), registry).children)
                val drag = nodes.first()
                assertEquals(4, nodes.size)
                assertEquals(listOf(NodeActionKind.DRAG), drag.actions)
                assertEquals("nested", requireNotNull(drag.children).single().testId)
                val params = drag.ext?.get("actionParams") as JsonObject
                assertEquals(JsonObject(mapOf("axis" to JsonString("horizontal"))), params.entries["drag"])
                assertTrue((registry.resolve(drag.id) as NodeHandle).isAlive())
                assertEquals(listOf(NodeActionKind.CLICK, NodeActionKind.DOUBLE_CLICK), nodes[1].actions)
                assertEquals(listOf(NodeActionKind.CLICK), nodes[2].actions)
                assertTrue(nodes[3].actions.isEmpty())
            }
        }
    }

    @Test
    fun removingSemanticsAndDragInvalidatesHandlesOnPlacedLayouts() {
        val active = mutableStateOf(true)
        val initial = CountDownLatch(1)
        val updated = CountDownLatch(1)
        ActivityScenario.launch(ComposeActivity::class.java).use { scenario ->
            lateinit var view: ComposeView
            lateinit var handles: List<NodeHandle>
            scenario.onActivity { activity ->
                view = ComposeView(activity)
                activity.setContentView(view)
                view.setContent {
                    val enabled = active.value
                    val drag = rememberDraggableState {}
                    Column(Modifier.size(if (enabled) 140.dp else 150.dp).onGloballyPositioned { (if (enabled) initial else updated).countDown() }) {
                        val base = Modifier.size(48.dp).then(UnrelatedElement)
                        Box(if (enabled) base.testTag("temporary") else base)
                        Box(if (enabled) base.draggable(drag, Orientation.Vertical) else base)
                    }
                }
            }
            assertTrue(initial.await(5, TimeUnit.SECONDS))
            scenario.onActivity {
                val registry = NodeRegistry()
                val nodes = requireNotNull(snapshot(view.getChildAt(0), registry).children)
                assertEquals(2, nodes.size)
                handles = nodes.map { registry.resolve(it.id) as NodeHandle }
                assertTrue(handles.all { it.isAlive() })
                active.value = false
            }
            assertTrue(updated.await(5, TimeUnit.SECONDS))
            scenario.onActivity {
                assertTrue(view.isAttachedToWindow)
                assertTrue(handles.none { it.isAlive() })
                assertTrue(snapshot(view.getChildAt(0), NodeRegistry()).children.isNullOrEmpty())
            }
        }
    }
}
