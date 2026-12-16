package io.github.mimichunterz.mobileuse.compose

import androidx.compose.runtime.collection.MutableVector
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.LayoutInfo
import androidx.compose.ui.node.ModifierNodeElement
import io.github.mimichunterz.mobileuse.protocol.ActionParams
import io.github.mimichunterz.mobileuse.protocol.DragActionParams
import io.github.mimichunterz.mobileuse.protocol.DragAxis
import io.github.mimichunterz.mobileuse.protocol.JsonObject
import io.github.mimichunterz.mobileuse.protocol.toExtEntry
import java.util.concurrent.ConcurrentHashMap

// LayoutInfo exposes neither drawing order nor the applied modifier without tooling metadata.
internal class LayoutAccess private constructor(type: Class<*>) {
    private val children = type.getMethod("getZSortedChildren")
    private val modifier = type.getMethod("getModifier")

    fun actions(layout: LayoutInfo): ModifierActions =
        (modifier.invoke(layout) as Modifier).foldIn(ModifierActions.Empty, ::readGesture)

    fun forEachReversed(layout: LayoutInfo, visit: (LayoutInfo) -> Unit) {
        val nodes = children.invoke(layout) as MutableVector<*>
        for (index in nodes.size - 1 downTo 0) visit(nodes[index] as LayoutInfo)
    }

    companion object {
        private val cache = ConcurrentHashMap<Class<*>, LayoutAccess>()
        fun of(layout: LayoutInfo): LayoutAccess = cache.getOrPut(layout.javaClass) { LayoutAccess(layout.javaClass) }
    }
}

internal data class ModifierActions(
    val doubleClick: Boolean,
    val drag: Boolean,
    val axis: DragAxis?,
    val pointerInput: Boolean,
) {
    companion object {
        val Empty = ModifierActions(false, false, null, false)
    }

    val hasGesture get() = doubleClick || drag || pointerInput

    fun extensions(): Map<String, JsonObject>? {
        val direction = axis ?: return null
        return mapOf(ActionParams(drag = DragActionParams(axis = direction)).toExtEntry())
    }
}

// InspectorInfo is lazy and may run host code. Check the gesture declaration before reading it.
private enum class Declaration { NONE, POINTER, GESTURE }

private val gestureDeclarations = ConcurrentHashMap<Class<*>, Declaration>()

private fun ModifierNodeElement<*>.declaration(): Declaration = gestureDeclarations.getOrPut(javaClass) {
    for (field in javaClass.declaredFields) {
        when (field.name) {
            "pointerInputHandler", "pointerInputEventHandler" -> return@getOrPut Declaration.POINTER
            "onDoubleClick", "startDragImmediately" -> return@getOrPut Declaration.GESTURE
        }
    }
    Declaration.NONE
}

private fun readGesture(actions: ModifierActions, element: Modifier.Element): ModifierActions {
    if (element !is ModifierNodeElement<*>) return actions
    when (element.declaration()) {
        Declaration.NONE -> return actions
        Declaration.POINTER -> return actions.copy(pointerInput = true)
        Declaration.GESTURE -> Unit
    }
    val name = element.nameFallback
    if (name != "combinedClickable" && name != "draggable" && name != "draggable2D" && name != "anchoredDraggable") return actions
    val properties = element.inspectableElements
    if (properties.firstOrNull { it.name == "enabled" }?.value != true) return actions
    if (name == "combinedClickable") {
        // The innermost combinedClickable consumes taps even when it only handles single clicks.
        val doubleClick = properties.firstOrNull { it.name == "onDoubleClick" }?.value != null
        return if (actions.doubleClick == doubleClick) actions else actions.copy(doubleClick = doubleClick)
    }
    val orientation = properties.firstOrNull { it.name == "orientation" }?.value as? Enum<*>
    val axis = when (orientation?.name) {
        "Horizontal" -> DragAxis.HORIZONTAL
        "Vertical" -> DragAxis.VERTICAL
        else -> null
    }
    return actions.copy(drag = true, axis = if (!actions.drag || actions.axis == axis) axis else null)
}
