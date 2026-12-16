package io.github.mimichunterz.mobileuse.sdk

import android.app.Activity
import android.os.Build
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityNodeInfo.AccessibilityAction
import android.widget.SeekBar
import androidx.test.core.app.ActivityScenario
import io.github.mimichunterz.mobileuse.core.NodeRegistry
import io.github.mimichunterz.mobileuse.core.SnapshotContext
import io.github.mimichunterz.mobileuse.protocol.NodeActionKind
import org.junit.Assert.assertEquals
import org.junit.Test

class ActionsActivity : Activity()

class A11yActionsTest {
    @Test
    fun readsRangeAndCustomActionsWithoutInferringScrollOrSwipe() {
        ActivityScenario.launch(ActionsActivity::class.java).use { scenario ->
            scenario.onActivity { context ->
                val registry = NodeRegistry().apply { beginSnapshot() }
                val snapshot = SnapshotContext(registry, true) { true }
                val bar = SeekBar(context)
                context.setContentView(bar)
                assertEquals(listOf(NodeActionKind.SET_PROGRESS), A11ySupport.readView(bar, snapshot).actions)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    bar.stateDescription = "15 percent"
                    assertEquals(listOf(NodeActionKind.SET_PROGRESS), A11ySupport.readView(bar, snapshot).actions)
                }
                val view = View(context)
                context.setContentView(view)
                view.accessibilityDelegate = object : View.AccessibilityDelegate() {
                    override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
                        super.onInitializeAccessibilityNodeInfo(host, info)
                        info.addAction(AccessibilityAction.ACTION_EXPAND)
                        info.addAction(AccessibilityAction.ACTION_COLLAPSE)
                        info.addAction(AccessibilityAction.ACTION_DISMISS)
                    }
                }
                assertEquals(
                    listOf(NodeActionKind.EXPAND, NodeActionKind.COLLAPSE, NodeActionKind.DISMISS),
                    A11ySupport.readView(view, snapshot).actions,
                )
                view.isEnabled = false
                assertEquals(emptyList<NodeActionKind>(), A11ySupport.readView(view, snapshot).actions)
            }
        }
    }
}
