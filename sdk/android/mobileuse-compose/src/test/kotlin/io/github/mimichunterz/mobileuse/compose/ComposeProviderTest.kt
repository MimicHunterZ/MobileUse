package io.github.mimichunterz.mobileuse.compose

import androidx.compose.ui.semantics.AccessibilityAction
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsConfiguration
import io.github.mimichunterz.mobileuse.core.RectPx
import io.github.mimichunterz.mobileuse.protocol.ACTION_PARAMS_EXT_KEY
import io.github.mimichunterz.mobileuse.protocol.ActionParams
import io.github.mimichunterz.mobileuse.protocol.DragActionParams
import io.github.mimichunterz.mobileuse.protocol.DragAxis
import io.github.mimichunterz.mobileuse.protocol.NodeActionKind
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class ComposeProviderTest {
    @Test
    fun acceptsOnlyMutuallyUniqueGeometry() {
        val a = RectPx(1, 2, 101, 52)
        val b = RectPx(2, 2, 102, 51)
        val c = RectPx(70, 70, 150, 150)
        assertEquals(mapOf(0 to 1), matchViews(listOf(c, a), listOf(b)))
        assertEquals(emptyMap(), matchViews(listOf(a, b), listOf(a)))
        assertEquals(emptyMap(), matchViews(listOf(a), listOf(a, b)))
    }

    @Test
    fun readsExplicitActions() {
        val config = SemanticsConfiguration()
        config[SemanticsActions.OnClick] = AccessibilityAction(null) { true }
        config[SemanticsActions.SetText] = AccessibilityAction(null) { true }
        assertEquals(listOf(NodeActionKind.CLICK, NodeActionKind.SET_TEXT), config.actions(ModifierActions.Empty))
    }

    @Test
    fun exposesOnlyEnabledCallbacks() {
        val config = SemanticsConfiguration()
        config[SemanticsActions.OnClick] = AccessibilityAction("label", null)
        config[SemanticsActions.SetProgress] = AccessibilityAction(null) { true }
        config[SemanticsActions.Expand] = AccessibilityAction(null) { true }
        config[SemanticsActions.Collapse] = AccessibilityAction(null) { true }
        config[SemanticsActions.Dismiss] = AccessibilityAction(null) { true }
        assertEquals(
            listOf(NodeActionKind.SET_PROGRESS, NodeActionKind.EXPAND, NodeActionKind.COLLAPSE, NodeActionKind.DISMISS),
            config.actions(ModifierActions.Empty),
        )
        config[androidx.compose.ui.semantics.SemanticsProperties.Disabled] = Unit
        assertEquals(emptyList(), config.actions(ModifierActions.Empty))
    }

    @Test
    fun encodesTypedDragAxisActionParams() {
        assertNull(ModifierActions(doubleClick = false, drag = true, axis = null).extensions())
        val horizontal = ModifierActions(doubleClick = false, drag = true, axis = DragAxis.HORIZONTAL).extensions()
        assertEquals(
            mapOf(ACTION_PARAMS_EXT_KEY to ActionParams(drag = DragActionParams(axis = DragAxis.HORIZONTAL)).toJson()),
            horizontal,
        )
        val vertical = ModifierActions(doubleClick = false, drag = true, axis = DragAxis.VERTICAL).extensions()
        assertEquals(
            ActionParams(drag = DragActionParams(axis = DragAxis.VERTICAL)),
            ActionParams.fromJson(vertical!!.getValue(ACTION_PARAMS_EXT_KEY)),
        )
    }
}
