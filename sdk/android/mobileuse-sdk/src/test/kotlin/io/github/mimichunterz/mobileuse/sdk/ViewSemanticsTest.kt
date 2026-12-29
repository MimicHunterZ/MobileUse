package io.github.mimichunterz.mobileuse.sdk

import android.view.accessibility.AccessibilityNodeInfo as Action
import io.github.mimichunterz.mobileuse.protocol.NodeActionKind
import io.github.mimichunterz.mobileuse.protocol.NodeState
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

// Synthetic platform properties. The SDK's live reader and its API guards
// are still exercised by instrumentation on the target Android runtime.
class ViewSemanticsTest {
    private class View(
        override val stateDescription: String? = null,
        override val progress: Int? = null,
        override val max: Int = 100,
        override val isEnabled: Boolean = true,
        override val isChecked: Boolean? = null,
        override val isSelected: Boolean = false,
        override val isFocused: Boolean = false,
        override val isScrollContainer: Boolean = false,
        override val isClickable: Boolean = false,
        override val isLongClickable: Boolean = false,
        override val hasEditableBuffer: Boolean = false,
        override val hasKeyListener: Boolean = false,
        override val text: String? = null,
        override val hint: String? = null,
        val editor: Boolean = false,
        val horizontal: Int? = null,
        val vertical: Int? = null,
    ) : ViewReading {
        override fun onCheckIsTextEditor() = editor
        override fun canScrollVertically(direction: Int) = direction == vertical
        override fun canScrollHorizontally(direction: Int) = direction == horizontal
    }

    private class Info(
        override val stateDescription: String? = null,
        override val rangeCurrent: Float? = null,
        override val rangeMax: Float = 10f,
        override val isEnabled: Boolean = true,
        override val isCheckable: Boolean = false,
        val checked: Int? = null,
        override val isChecked: Boolean = false,
        override val isScrollable: Boolean = false,
        override val isSelected: Boolean = false,
        override val isFocused: Boolean = false,
        override val isAccessibilityFocused: Boolean = false,
        override val isClickable: Boolean = false,
        override val isLongClickable: Boolean = false,
        override val isEditable: Boolean = false,
        override val text: String? = null,
        override val isShowingHintText: Boolean = false,
        override val hintText: String? = null,
        override val contentDescription: String? = null,
        val actions: List<Int> = emptyList(),
    ) : AccessibilityReading {
        override val checkedState get() = checkNotNull(checked) { "getChecked is unavailable" }
        override val actionCount get() = actions.size
        override fun actionId(index: Int) = actions[index]
    }

    private fun read(api: Int, view: View? = null, info: Info? = null) =
        ViewSemantics.read(api, view, info, emptyList())

    @Test
    fun distinguishesHintsFromAnActualValueEqualToTheHint() {
        val empty = View(text = "", hint = "Email")
        val info = Info(text = "Email", hintText = "Email")
        assertNull(read(24, empty, info).text)
        assertNull(read(25, empty, info).hint)
        assertEquals("Email", read(25, View(text = "Email", hint = "Email"), info).text)
        assertEquals("Email", read(25, info = info).text)
        assertEquals("Email", read(26, empty, info).text)
        val showing = read(26, empty, Info(text = "Email", hintText = "Email", isShowingHintText = true))
        assertNull(showing.text)
        assertEquals("Email", showing.hint)
        assertNull(read(35, info = Info(text = "", hintText = "")).hint)
    }

    @Test
    fun stateDescriptionsTakePrecedenceOnlyOnSupportedVersions() {
        val view = View(stateDescription = "Done", progress = 25)
        val info = Info(stateDescription = "25 percent", rangeCurrent = 2.5f)
        assertEquals("2.5/10", read(29, view, info).value)
        assertEquals("Done", read(30, view, info).value)
        assertEquals("25 percent", read(30, View(stateDescription = ""), info).value)
        assertEquals("0/10", read(35, View(progress = 25), Info(rangeCurrent = 0f)).value)
        assertEquals("25/100", read(24, view).value)
    }

    @Test
    fun triStateIsNotCollapsedIntoTheLegacyBoolean() {
        val view = View(isChecked = true)
        val legacy = Info(isCheckable = true, isChecked = false)
        assertEquals(true, read(35, view, legacy).state.checked)
        assertEquals(false, read(35, info = legacy).state.checked)
        assertEquals(true, read(37, view, Info()).state.checked)
        for ((raw, expected) in listOf(0 to false, 1 to true, 2 to null, 99 to null)) {
            val info = Info(isCheckable = true, checked = raw, isChecked = true)
            assertEquals(expected, read(36, view, info).state.checked)
            assertEquals(expected, read(37, info = info).state.checked)
        }
    }

    @Test
    fun aReadOnlyBufferCannotAdvertiseTextEntry() {
        val info = Info(isEditable = true, actions = listOf(Action.ACTION_SET_TEXT))
        for (view in listOf(View(hasEditableBuffer = true, editor = true), View(hasEditableBuffer = true, hasKeyListener = true))) {
            assertEquals(emptyList(), read(35, view, info).actions)
        }
        val editable = View(hasEditableBuffer = true, hasKeyListener = true, editor = true)
        assertEquals(listOf(NodeActionKind.SET_TEXT), read(35, editable).actions)
        assertEquals(listOf(NodeActionKind.SET_TEXT), read(35, info = info).actions)
    }

    @Test
    fun rangeAdjustmentAndScrollContainerDoNotImplyAScrollAction() {
        val actions = listOf(Action.ACTION_SCROLL_FORWARD, Action.ACTION_SCROLL_BACKWARD, android.R.id.accessibilityActionSetProgress)
        val range = read(35, info = Info(rangeCurrent = 2f, actions = actions))
        assertEquals(listOf(NodeActionKind.SET_PROGRESS), range.actions)
        assertNull(range.state.scrollable)
        val container = read(35, View(isScrollContainer = true))
        assertEquals(true, container.state.scrollable)
        assertEquals(emptyList(), container.actions)
        val scrolls = listOf(
            read(24, View(vertical = -1)), read(24, View(horizontal = 1)),
            read(35, info = Info(actions = listOf(Action.ACTION_SCROLL_FORWARD))),
            read(35, info = Info(rangeCurrent = 0f, isScrollable = true, actions = listOf(Action.ACTION_SCROLL_BACKWARD))),
            read(35, info = Info(actions = listOf(android.R.id.accessibilityActionPageUp))),
        )
        for (fields in scrolls) {
            assertEquals(listOf(NodeActionKind.SCROLL), fields.actions)
            assertEquals(true, fields.state.scrollable)
        }
    }

    @Test
    fun mergesCapabilitiesOnceAndOnlyUsesAccessibilityFocusOnVirtualChildren() {
        val actions = listOf(Action.ACTION_DISMISS, Action.ACTION_CLICK, Action.ACTION_EXPAND, Action.ACTION_COLLAPSE)
        val info = Info(isLongClickable = true, isAccessibilityFocused = true, contentDescription = "Menu", actions = actions)
        val native = read(35, View(isClickable = true, isSelected = true), info)
        assertEquals(NodeState(enabled = true, selected = true), native.state)
        assertEquals(
            listOf(NodeActionKind.CLICK, NodeActionKind.LONG_CLICK, NodeActionKind.EXPAND, NodeActionKind.COLLAPSE, NodeActionKind.DISMISS),
            native.actions,
        )
        val virtual = ViewSemantics.read(35, null, info, listOf(7, 3))
        assertEquals("Menu", virtual.label)
        assertEquals(true, virtual.state.focused)
        assertEquals(listOf(7, 3), virtual.childIds)
        for (disabled in listOf(read(35, View(isEnabled = false), info), read(35, View(isClickable = true), Info(isEnabled = false)))) {
            assertEquals(false, disabled.state.enabled)
            assertEquals(emptyList(), disabled.actions)
        }
    }
}
