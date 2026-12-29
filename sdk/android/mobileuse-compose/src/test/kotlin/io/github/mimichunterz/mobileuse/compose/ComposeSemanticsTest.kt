package io.github.mimichunterz.mobileuse.compose

import androidx.compose.ui.semantics.AccessibilityAction
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.ScrollAxisRange
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsConfiguration
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.text.AnnotatedString
import io.github.mimichunterz.mobileuse.protocol.NodeActionKind
import io.github.mimichunterz.mobileuse.protocol.NodeState
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ComposeSemanticsTest {
    @Test
    fun preservesTextOrderAndAnEmptyEditorOverridesStaticText() {
        val raw = SemanticsConfiguration()
        raw[SemanticsProperties.Text] = listOf(AnnotatedString("First"), AnnotatedString("Second"))
        raw[SemanticsProperties.ContentDescription] = listOf("First", "Second")
        assertTrue(raw.hasText)
        assertFalse(raw.emptyEditor)
        assertEquals("First\nSecond", raw.nodeText)
        assertEquals("First, Second", raw.labelFor(raw.nodeText))
        raw[SemanticsProperties.EditableText] = AnnotatedString("")
        assertTrue(raw.emptyEditor)
        assertEquals("", raw.nodeText)
        raw[SemanticsProperties.EditableText] = AnnotatedString("First, Second")
        assertEquals("First, Second", raw.nodeText)
        assertNull(raw.labelFor(raw.nodeText))
    }

    @Test
    fun keepsRoleTestTagAndExplicitFalseSeparateFromMissingFields() {
        val raw = SemanticsConfiguration()
        assertNull(raw.nodeRole)
        assertEquals(NodeState(true), raw.nodeState(false))
        raw[SemanticsProperties.Role] = Role.Checkbox
        raw[SemanticsProperties.TestTag] = "archive"
        raw[SemanticsProperties.Focused] = false
        raw[SemanticsProperties.Selected] = false
        assertEquals("Checkbox", raw.nodeRole)
        assertEquals("archive", raw.testTag)
        for ((state, checked) in listOf(ToggleableState.On to true, ToggleableState.Off to false,
            ToggleableState.Indeterminate to null)) {
            raw[SemanticsProperties.ToggleableState] = state
            assertEquals(NodeState(true, checked = checked, selected = false, focused = false), raw.nodeState(false))
        }
    }

    @Test
    fun stateDescriptionPrecedesTheUnroundedRange() {
        val raw = SemanticsConfiguration()
        raw[SemanticsProperties.ProgressBarRangeInfo] = ProgressBarRangeInfo(2.5f, 0f..10f)
        assertEquals("2.5/10.0", raw.nodeValue)
        raw[SemanticsProperties.StateDescription] = "One quarter"
        assertEquals("One quarter", raw.nodeValue)
    }

    @Test
    fun mergingGestureAndSemanticsActionsNeverInvokesCallbacks() {
        val raw = SemanticsConfiguration()
        val modifiers = ModifierActions.Empty.copy(doubleClick = true, drag = true)
        raw[SemanticsActions.OnClick] = AccessibilityAction("click") { error("must not click") }
        raw[SemanticsActions.OnLongClick] = AccessibilityAction(null) { error("must not hold") }
        raw[SemanticsActions.SetText] = AccessibilityAction(null) { error("must not edit") }
        raw[SemanticsActions.ScrollBy] = AccessibilityAction(null) { _, _ -> error("must not scroll") }
        raw[SemanticsActions.ScrollToIndex] = AccessibilityAction(null) { error("must not scroll") }
        val actions = raw.actions(modifiers)
        assertEquals(
            listOf(NodeActionKind.CLICK, NodeActionKind.DOUBLE_CLICK, NodeActionKind.LONG_CLICK,
                NodeActionKind.DRAG, NodeActionKind.SET_TEXT, NodeActionKind.SCROLL),
            actions,
        )
        assertTrue(raw.scrollable(actions))
        raw[SemanticsProperties.Disabled] = Unit
        val disabled = raw.actions(modifiers)
        assertTrue(disabled.isEmpty())
        assertFalse(raw.nodeState(raw.scrollable(disabled)).enabled)
        assertTrue(raw.intercepts(modifiers, disabled))
    }

    @Test
    fun separatesHitInterceptionScrollRangeAndUsableActions() {
        val raw = SemanticsConfiguration()
        assertFalse(raw.intercepts(ModifierActions.Empty, emptyList()))
        assertTrue(raw.intercepts(ModifierActions.Empty.copy(pointerInput = true), emptyList()))
        raw[SemanticsActions.OnClick] = AccessibilityAction("Unavailable", null)
        assertTrue(raw.intercepts(ModifierActions.Empty, emptyList()))
        assertTrue(raw.actions(ModifierActions.Empty).isEmpty())
        val axis = ScrollAxisRange({ error("must not read position") }, { error("must not read range") })
        for (key in listOf(SemanticsProperties.HorizontalScrollAxisRange, SemanticsProperties.VerticalScrollAxisRange)) {
            val scroll = SemanticsConfiguration()
            scroll[key] = axis
            val actions = scroll.actions(ModifierActions.Empty)
            assertTrue(actions.isEmpty())
            assertEquals(true, scroll.nodeState(scroll.scrollable(actions)).scrollable)
            assertFalse(scroll.intercepts(ModifierActions.Empty, actions))
        }
    }
}
