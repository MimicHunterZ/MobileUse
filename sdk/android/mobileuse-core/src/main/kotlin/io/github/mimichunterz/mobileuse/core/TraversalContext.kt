package io.github.mimichunterz.mobileuse.core

import io.github.mimichunterz.mobileuse.protocol.NodeVisibility
import io.github.mimichunterz.mobileuse.protocol.NodeVisibilityBlocked
import io.github.mimichunterz.mobileuse.protocol.NodeVisibilityHidden
import io.github.mimichunterz.mobileuse.protocol.NodeVisibilityOffscreen
import io.github.mimichunterz.mobileuse.protocol.OffscreenDirection
import io.github.mimichunterz.mobileuse.protocol.RawNode
import io.github.mimichunterz.mobileuse.protocol.Rect

data class RectPx(val left: Int, val top: Int, val right: Int, val bottom: Int) {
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

class OverlayBlocker(val bounds: RectPx, val byName: String, val resolveId: (NodeRegistry) -> Int)

data class TraversalContext(
    val screenRect: RectPx,
    val clipRect: RectPx,
    val scrollBounds: RectPx?,
    val accumulatedAlpha: Float,
    val modalBlocker: OverlayBlocker?,
    val overlayBlockers: List<OverlayBlocker>,
    val siblingBlockers: MutableList<OverlayBlocker> = mutableListOf(),
    val touchClip: RectPx? = null,
    val snapshotChild: (Any, TraversalContext) -> RawNode?,
) {
    fun touchBounds(visible: RectPx): RectPx {
        val clip = touchClip ?: return visible
        val overlap = visible.intersect(clip)
        return if (overlap.empty) RectPx(0, 0, 0, 0) else overlap
    }

    fun rectangularClip(bounds: RectPx, touch: RectPx): Rect? {
        if (touch == bounds || touch.empty && touchClip == null) return null
        return touch.toRect()
    }

    fun forChild(above: MutableList<OverlayBlocker>): TraversalContext = copy(
        overlayBlockers = if (above.isEmpty()) overlayBlockers else overlayBlockers + above,
        siblingBlockers = above,
    )

    fun blockerIds(visible: RectPx, descendants: List<OverlayBlocker>, registry: NodeRegistry): List<Int>? {
        if (visible.empty || overlayBlockers.isEmpty() && descendants.isEmpty()) return null
        return buildList {
            fun collect(candidates: List<OverlayBlocker>) {
                for (candidate in candidates) {
                    if (!candidate.bounds.intersect(visible).empty) add(candidate.resolveId(registry))
                }
            }
            collect(overlayBlockers)
            collect(descendants)
        }.takeIf { it.isNotEmpty() }
    }

    fun publishBlockers(bounds: RectPx, name: String, id: Int, intercepts: Boolean, descendants: List<OverlayBlocker>) {
        if (intercepts && !bounds.empty) {
            siblingBlockers.add(OverlayBlocker(bounds, name) { id })
        } else {
            siblingBlockers.addAll(descendants)
        }
    }

    fun visibility(bounds: RectPx, checkOverlay: Boolean, registry: NodeRegistry): NodeVisibility? {
        if (accumulatedAlpha < 0.01f || bounds.empty) return NodeVisibilityHidden
        val visible = bounds.intersect(clipRect)
        if (visible.empty) {
            val ref = scrollBounds ?: clipRect.takeUnless { it.empty } ?: screenRect
            return NodeVisibilityOffscreen(bounds.directionFrom(ref))
        }
        val blocker = modalBlocker ?: if (checkOverlay) {
            overlayBlockers.firstOrNull { it.bounds.containsCenter(visible) }
        } else null
        return blocker?.let { NodeVisibilityBlocked(it.resolveId(registry), it.byName, inferred = true) }
    }
}
