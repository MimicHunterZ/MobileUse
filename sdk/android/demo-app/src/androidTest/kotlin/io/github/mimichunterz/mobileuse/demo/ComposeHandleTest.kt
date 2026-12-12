package io.github.mimichunterz.mobileuse.demo

import android.view.View
import androidx.compose.material.Text
import androidx.compose.runtime.DisposableEffect
import androidx.compose.ui.Modifier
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
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ComposeHandleTest {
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
                val provider = ComposeProvider()
                host = view.getChildAt(0)
                assertTrue(provider.claims(host))
                val registry = NodeRegistry()
                val ctx = SnapshotContext(registry, true, RequestCancellation()) { false }
                val screen = RectPx(0, 0, host.width, host.height)
                val traversal = TraversalContext(screen, screen, null, 1f, null, emptyList()) { _, _ ->
                    error("Unexpected embedded view")
                }
                val tree = requireNotNull(provider.snapshot(host, ctx, traversal))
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
