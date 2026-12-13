package io.github.mimichunterz.mobileuse.demo

import android.view.View
import androidx.compose.material.Text
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.testTag
import androidx.test.core.app.ActivityScenario
import io.github.mimichunterz.mobileuse.compose.ComposeProvider
import io.github.mimichunterz.mobileuse.core.NodeHandle
import io.github.mimichunterz.mobileuse.core.NodeRegistry
import io.github.mimichunterz.mobileuse.core.RectPx
import io.github.mimichunterz.mobileuse.core.RequestCancellation
import io.github.mimichunterz.mobileuse.core.SnapshotContext
import io.github.mimichunterz.mobileuse.core.TraversalContext
import io.github.mimichunterz.mobileuse.demo.debug.ComposeActivity
import io.github.mimichunterz.mobileuse.protocol.RawNode
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ComposeHandleTest {
    private fun snapshot(host: View, registry: NodeRegistry): RawNode {
        val provider = ComposeProvider()
        assertTrue(provider.claims(host))
        registry.beginSnapshot()
        val ctx = SnapshotContext(registry, true, RequestCancellation()) { false }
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
}
