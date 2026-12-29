package io.github.mimichunterz.mobileuse.sdk

import android.view.accessibility.AccessibilityNodeInfo
import io.github.mimichunterz.mobileuse.protocol.NodeActionKind
import io.github.mimichunterz.mobileuse.protocol.NodeState

// The reader borrows framework objects only during one synchronous call.
// Version selection and merging belong here, including on the host JVM.
internal interface ViewReading {
    val stateDescription: CharSequence?
    val progress: Int?
    val max: Int
    val isEnabled: Boolean
    val isChecked: Boolean?
    val isSelected: Boolean
    val isFocused: Boolean
    val isScrollContainer: Boolean
    val isClickable: Boolean
    val isLongClickable: Boolean
    val hasEditableBuffer: Boolean
    val hasKeyListener: Boolean
    val text: CharSequence?
    val hint: CharSequence?
    fun onCheckIsTextEditor(): Boolean
    fun canScrollVertically(direction: Int): Boolean
    fun canScrollHorizontally(direction: Int): Boolean
}

internal interface AccessibilityReading {
    val stateDescription: CharSequence?
    val rangeCurrent: Float?
    val rangeMax: Float
    val isEnabled: Boolean
    val isCheckable: Boolean
    val checkedState: Int
    val isChecked: Boolean
    val isScrollable: Boolean
    val isSelected: Boolean
    val isFocused: Boolean
    val isAccessibilityFocused: Boolean
    val isClickable: Boolean
    val isLongClickable: Boolean
    val isEditable: Boolean
    val text: CharSequence?
    val isShowingHintText: Boolean
    val hintText: CharSequence?
    val contentDescription: CharSequence?
    val actionCount: Int
    fun actionId(index: Int): Int
}

internal data class ViewFields(
    val text: String?,
    val value: String?,
    val label: String?,
    val hint: String?,
    val state: NodeState,
    val actions: List<NodeActionKind>,
    val childIds: List<Int>,
)

internal object ViewSemantics {
    fun read(api: Int, view: ViewReading?, info: AccessibilityReading?, childIds: List<Int>): ViewFields {
        val viewState = if (api >= 30) view?.stateDescription?.toString()?.ifEmpty { null } else null
        val infoState = if (api >= 30) info?.stateDescription?.toString()?.ifEmpty { null } else null
        val progress = view?.progress?.let { "$it/${view.max}" }
        val range = info?.rangeCurrent?.let { "${formatNumber(it)}/${formatNumber(info.rangeMax)}" }
        val value = resolveFallbackValue(viewState, infoState, range, progress)
        val enabled = view?.isEnabled != false && info?.isEnabled != false
        val checked = when {
            info?.isCheckable == true && api >= 36 -> when (info.checkedState) {
                0 -> false
                1 -> true
                else -> null
            }
            else -> view?.isChecked ?: info?.takeIf { it.isCheckable }?.isChecked
        }
        val canScroll = (view != null && (view.canScrollVertically(1) || view.canScrollVertically(-1) ||
            view.canScrollHorizontally(1) || view.canScrollHorizontally(-1))) ||
            (info != null && info.anyAction { isScrollAction(it, info) })
        val scrollable = canScroll || view?.isScrollContainer == true || info?.isScrollable == true
        val state = NodeState(
            enabled = enabled,
            checked = checked,
            selected = true.takeIf { view?.isSelected == true || info?.isSelected == true },
            focused = true.takeIf { view?.isFocused == true || info?.isFocused == true ||
                (view == null && info?.isAccessibilityFocused == true) },
            scrollable = true.takeIf { scrollable },
        )
        val actions = buildList {
            if (!enabled) return@buildList
            if (view?.isClickable == true || info?.isClickable == true || info.hasAction(AccessibilityNodeInfo.ACTION_CLICK)) {
                add(NodeActionKind.CLICK)
            }
            if (view?.isLongClickable == true || info?.isLongClickable == true || info.hasAction(AccessibilityNodeInfo.ACTION_LONG_CLICK)) {
                add(NodeActionKind.LONG_CLICK)
            }
            // A read-only TextView can keep an editable buffer and advertise ACTION_SET_TEXT.
            val editable = if (view?.hasEditableBuffer == true) {
                view.onCheckIsTextEditor() && view.hasKeyListener
            } else {
                info?.isEditable == true || info.hasAction(AccessibilityNodeInfo.ACTION_SET_TEXT) || view?.onCheckIsTextEditor() == true
            }
            if (editable) add(NodeActionKind.SET_TEXT)
            if (canScroll) add(NodeActionKind.SCROLL)
            if (info.hasAction(android.R.id.accessibilityActionSetProgress)) add(NodeActionKind.SET_PROGRESS)
            if (info.hasAction(AccessibilityNodeInfo.ACTION_EXPAND)) add(NodeActionKind.EXPAND)
            if (info.hasAction(AccessibilityNodeInfo.ACTION_COLLAPSE)) add(NodeActionKind.COLLAPSE)
            if (info.hasAction(AccessibilityNodeInfo.ACTION_DISMISS)) add(NodeActionKind.DISMISS)
        }
        val infoText = info?.text?.toString()?.takeIf { it.isNotEmpty() }
        val showingHint: Boolean
        val hint: String?
        if (api >= 26) {
            showingHint = info?.isShowingHintText == true
            hint = info?.hintText?.toString()?.takeIf { it.isNotEmpty() }
        } else {
            showingHint = infoText != null && view != null && view.text.isNullOrEmpty() &&
                infoText == view.hint?.toString()
            hint = null
        }
        val text = infoText?.takeIf { !showingHint }
        val label = info?.contentDescription?.toString()?.takeIf { it.isNotEmpty() }
        return ViewFields(text, value, label, hint, state, actions, childIds)
    }

    private inline fun AccessibilityReading.anyAction(matches: (Int) -> Boolean): Boolean {
        for (i in 0 until actionCount) if (matches(actionId(i))) return true
        return false
    }

    private fun AccessibilityReading?.hasAction(id: Int) = this?.anyAction { it == id } == true

    private fun isScrollAction(id: Int, info: AccessibilityReading): Boolean = when (id) {
        // Range controls also use forward/backward to adjust their value.
        AccessibilityNodeInfo.ACTION_SCROLL_FORWARD,
        AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD -> info.isScrollable || info.rangeCurrent == null
        android.R.id.accessibilityActionScrollUp,
        android.R.id.accessibilityActionScrollDown,
        android.R.id.accessibilityActionScrollLeft,
        android.R.id.accessibilityActionScrollRight,
        android.R.id.accessibilityActionScrollToPosition,
        android.R.id.accessibilityActionScrollInDirection,
        android.R.id.accessibilityActionPageLeft,
        android.R.id.accessibilityActionPageRight,
        android.R.id.accessibilityActionPageUp,
        android.R.id.accessibilityActionPageDown -> true
        else -> false
    }

    internal fun resolveFallbackValue(
        viewStateDescription: String?,
        infoStateDescription: String?,
        infoRangeValue: String?,
        progressFallback: String?,
    ): String? {
        return viewStateDescription ?: infoStateDescription ?: infoRangeValue ?: progressFallback
    }

    private fun formatNumber(v: Float): String {
        val asInt = v.toInt()
        return if (v == asInt.toFloat()) asInt.toString() else v.toString()
    }
}
