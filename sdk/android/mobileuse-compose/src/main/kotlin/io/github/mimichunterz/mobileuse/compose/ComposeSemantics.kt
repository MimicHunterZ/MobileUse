package io.github.mimichunterz.mobileuse.compose

import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsConfiguration
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.state.ToggleableState
import io.github.mimichunterz.mobileuse.protocol.NodeActionKind
import io.github.mimichunterz.mobileuse.protocol.NodeState

// A SemanticsConfiguration can be constructed directly on the JVM. No layout
// access, callback execution or platform input belongs in this projection.
internal val SemanticsConfiguration.nodeRole get() = getOrNull(SemanticsProperties.Role)?.toString()
internal val SemanticsConfiguration.testTag get() = getOrNull(SemanticsProperties.TestTag)
internal val SemanticsConfiguration.hasText get() = contains(SemanticsProperties.Text)
internal val SemanticsConfiguration.emptyEditor get() = getOrNull(SemanticsProperties.EditableText)?.text == ""

internal val SemanticsConfiguration.nodeText get() = getOrNull(SemanticsProperties.EditableText)?.text
    ?: getOrNull(SemanticsProperties.Text)?.joinToString("\n") { it.text }

internal fun SemanticsConfiguration.labelFor(text: String?) =
    getOrNull(SemanticsProperties.ContentDescription)?.joinToString(", ")?.takeUnless { it == text }

internal val SemanticsConfiguration.nodeValue get() = getOrNull(SemanticsProperties.StateDescription)
    ?: getOrNull(SemanticsProperties.ProgressBarRangeInfo)?.let { "${it.current}/${it.range.endInclusive}" }

internal fun SemanticsConfiguration.scrollable(actions: List<NodeActionKind>) =
    contains(SemanticsProperties.VerticalScrollAxisRange) ||
        contains(SemanticsProperties.HorizontalScrollAxisRange) || NodeActionKind.SCROLL in actions

internal fun SemanticsConfiguration.intercepts(modifiers: ModifierActions, actions: List<NodeActionKind>) =
    modifiers.pointerInput || actions.isNotEmpty() || contains(SemanticsActions.OnClick) ||
        contains(SemanticsActions.OnLongClick) || contains(SemanticsActions.SetText) ||
        contains(SemanticsActions.ScrollBy) || contains(SemanticsActions.ScrollToIndex)

internal fun SemanticsConfiguration.nodeState(scrollable: Boolean) = NodeState(
    enabled = !contains(SemanticsProperties.Disabled),
    checked = when (getOrNull(SemanticsProperties.ToggleableState)) {
        ToggleableState.On -> true
        ToggleableState.Off -> false
        else -> null
    },
    selected = getOrNull(SemanticsProperties.Selected),
    focused = getOrNull(SemanticsProperties.Focused),
    scrollable = scrollable.takeIf { it },
)

internal fun SemanticsConfiguration.actions(modifiers: ModifierActions) = buildList {
    if (this@actions.contains(SemanticsProperties.Disabled)) return@buildList
    if (getOrNull(SemanticsActions.OnClick)?.action != null) add(NodeActionKind.CLICK)
    if (modifiers.doubleClick) add(NodeActionKind.DOUBLE_CLICK)
    if (getOrNull(SemanticsActions.OnLongClick)?.action != null) add(NodeActionKind.LONG_CLICK)
    if (modifiers.drag) add(NodeActionKind.DRAG)
    if (getOrNull(SemanticsActions.SetText)?.action != null) add(NodeActionKind.SET_TEXT)
    if (getOrNull(SemanticsActions.ScrollBy)?.action != null ||
        getOrNull(SemanticsActions.ScrollToIndex)?.action != null
    ) add(NodeActionKind.SCROLL)
    if (getOrNull(SemanticsActions.SetProgress)?.action != null) add(NodeActionKind.SET_PROGRESS)
    if (getOrNull(SemanticsActions.Expand)?.action != null) add(NodeActionKind.EXPAND)
    if (getOrNull(SemanticsActions.Collapse)?.action != null) add(NodeActionKind.COLLAPSE)
    if (getOrNull(SemanticsActions.Dismiss)?.action != null) add(NodeActionKind.DISMISS)
}
