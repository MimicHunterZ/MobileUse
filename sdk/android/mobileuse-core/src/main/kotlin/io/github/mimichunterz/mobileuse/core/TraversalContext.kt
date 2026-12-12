package io.github.mimichunterz.mobileuse.core

import io.github.mimichunterz.mobileuse.protocol.NodeVisibility
import io.github.mimichunterz.mobileuse.protocol.NodeVisibilityBlocked
import io.github.mimichunterz.mobileuse.protocol.NodeVisibilityHidden
import io.github.mimichunterz.mobileuse.protocol.NodeVisibilityOffscreen
import io.github.mimichunterz.mobileuse.protocol.OffscreenDirection
import io.github.mimichunterz.mobileuse.protocol.RawNode
import io.github.mimichunterz.mobileuse.protocol.Rect

public data class RectPx(val left: Int, val top: Int, val right: Int, val bottom: Int) {
    val empty: Boolean get() = left >= right || top >= bottom

    fun intersect(other: RectPx): RectPx = RectPx(
        maxOf(left, other.left), maxOf(top, other.top),
        minOf(right, other.right), minOf(bottom, other.bottom),
    )

    fun containsCenter(other: RectPx): Boolean {
        val x = (other.left + other.right) / 2
        val y = (other.top + other.bottom) / 2
        return x in left until right && y in top until bottom
    }

    fun directionFrom(ref: RectPx): OffscreenDirection? = when {
        bottom <= ref.top -> OffscreenDirection.ABOVE
        top >= ref.bottom -> OffscreenDirection.BELOW
        right <= ref.left -> OffscreenDirection.LEFT
        left >= ref.right -> OffscreenDirection.RIGHT
        else -> null
    }

    fun toRect(): Rect = Rect(left.toDouble(), top.toDouble(), (right - left).toDouble(), (bottom - top).toDouble())
}

public class OverlayBlocker(val bounds: RectPx, val byName: String, val resolveId: (NodeRegistry) -> Int)

public data class TraversalContext(
    val screenRect: RectPx,
    val clipRect: RectPx,
    val scrollBounds: RectPx?,
    val accumulatedAlpha: Float,
    val modalBlocker: OverlayBlocker?,
    val overlayBlockers: List<OverlayBlocker>,
    val snapshotChild: (Any, TraversalContext) -> RawNode?,
) {
    fun visibility(bounds: RectPx, interactive: Boolean, registry: NodeRegistry): NodeVisibility? {
        if (accumulatedAlpha < 0.01f || bounds.empty) return NodeVisibilityHidden
        val visible = bounds.intersect(clipRect)
        if (visible.empty) {
            val ref = scrollBounds ?: clipRect.takeUnless { it.empty } ?: screenRect
            return NodeVisibilityOffscreen(bounds.directionFrom(ref))
        }
        val blocker = modalBlocker ?: if (interactive) {
            overlayBlockers.firstOrNull { it.bounds.containsCenter(visible) }
        } else null
        return blocker?.let { NodeVisibilityBlocked(it.resolveId(registry), it.byName, inferred = true) }
    }
}
