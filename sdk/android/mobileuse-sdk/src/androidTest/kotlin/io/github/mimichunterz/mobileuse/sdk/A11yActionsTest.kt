package io.github.mimichunterz.mobileuse.sdk

import android.app.Activity
import android.os.Build
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityNodeInfo.AccessibilityAction
import android.widget.CheckBox
import android.widget.EditText
import android.widget.SeekBar
import androidx.test.core.app.ActivityScenario
import io.github.mimichunterz.mobileuse.core.NodeRegistry
import io.github.mimichunterz.mobileuse.core.SnapshotContext
import io.github.mimichunterz.mobileuse.protocol.NodeActionKind
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ActionsActivity : Activity()

class A11yActionsTest {
    @Test
    fun readsHintsAndCheckboxStatesThroughThePlatform() {
        ActivityScenario.launch(ActionsActivity::class.java).use { scenario ->
            scenario.onActivity { activity ->
                val snapshot = SnapshotContext(NodeRegistry(), true) { true }
                // A plain TextView can bypass node-info creation. Exercise the
                // delegate path and verify what the framework actually supplied.
                var observed: String? = null
                val field = EditText(activity).apply {
                    hint = "Email"
                    accessibilityDelegate = object : View.AccessibilityDelegate() {
                        override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
                            super.onInitializeAccessibilityNodeInfo(host, info)
                            observed = info.text?.toString()
                        }
                    }
                }
                activity.setContentView(field)
                assertNull(A11ySupport.readView(field, snapshot).text)
                assertEquals("Email", observed)
                observed = null
                field.setText("Email")
                assertEquals("Email", A11ySupport.readView(field, snapshot).text)
                assertEquals("Email", observed)

                val box = CheckBox(activity).apply { isChecked = true }
                activity.setContentView(box)
                assertEquals(true, A11ySupport.readView(box, snapshot).state.checked)
                if (Build.VERSION.SDK_INT >= 36) {
                    val type = AccessibilityNodeInfo::class.java
                    val partial = type.getField("CHECKED_STATE_PARTIAL").getInt(null)
                    val setChecked = type.getMethod("setChecked", Integer.TYPE)
                    box.accessibilityDelegate = object : View.AccessibilityDelegate() {
                        override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
                            super.onInitializeAccessibilityNodeInfo(host, info)
                            setChecked.invoke(info, partial)
                        }
                    }
                    assertNull(A11ySupport.readView(box, snapshot).state.checked)
                }
            }
        }
    }

    @Test
    fun readsRangeAndCustomActionsWithoutInferringScrollOrSwipe() {
        ActivityScenario.launch(ActionsActivity::class.java).use { scenario ->
            scenario.onActivity { context ->
                val registry = NodeRegistry()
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
