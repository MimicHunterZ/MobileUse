package io.github.mimichunterz.mobileuse.core

import android.graphics.Matrix
import android.graphics.RectF
import android.view.View
import io.github.mimichunterz.mobileuse.protocol.HitPath
import io.github.mimichunterz.mobileuse.protocol.HitPathL
import io.github.mimichunterz.mobileuse.protocol.HitPathM
import io.github.mimichunterz.mobileuse.protocol.HitPathZ
import kotlin.math.roundToInt

class MountedView(val view: View, val geometry: ViewGeometry)

class ViewGeometry private constructor(val bounds: RectPx, private val matrix: Matrix?) {
    fun mapRect(rect: RectF): RectF {
        val box = RectF(rect)
        if (matrix == null) box.offset(bounds.left.toFloat(), bounds.top.toFloat()) else matrix.mapRect(box)
        return box
    }

    fun map(rect: RectF): RectPx {
        val box = mapRect(rect)
        return RectPx(box.left.roundToInt(), box.top.roundToInt(), box.right.roundToInt(), box.bottom.roundToInt())
    }

    fun hitPath(view: View, clip: RectPx): HitPath? {
        if (matrix == null || matrix.rectStaysRect() || clip.empty) return null
        val local = RectF(0f, 0f, view.width.toFloat(), view.height.toFloat())
        view.clipBounds?.let { if (!local.intersect(RectF(it))) return null }
        val corners = floatArrayOf(
            local.left, local.top, local.right, local.top,
            local.right, local.bottom, local.left, local.bottom,
        )
        matrix.mapPoints(corners)
        return screenPath(corners, clip)
    }

    fun mount(view: View, rect: RectF): MountedView {
        val transform = matrix?.let { Matrix(it) } ?: Matrix().apply {
            setTranslate(bounds.left.toFloat(), bounds.top.toFloat())
        }
        transform.preTranslate(rect.left, rect.top)
        transform.preScale(rect.width() / view.width.coerceAtLeast(1), rect.height() / view.height.coerceAtLeast(1))
        return MountedView(view, ViewGeometry(map(rect), transform))
    }

    fun child(parent: View, view: View): ViewGeometry {
        val x = view.left - parent.scrollX
        val y = view.top - parent.scrollY
        if (matrix == null && view.matrix.isIdentity) return translated(view, bounds.left + x, bounds.top + y)
        val transform = matrix?.let { Matrix(it) } ?: Matrix().apply {
            setTranslate(bounds.left.toFloat(), bounds.top.toFloat())
        }
        transform.preTranslate(x.toFloat(), y.toFloat())
        transform.preConcat(view.matrix)
        val box = RectF(0f, 0f, view.width.toFloat(), view.height.toFloat())
        transform.mapRect(box)
        return ViewGeometry(
            RectPx(box.left.roundToInt(), box.top.roundToInt(), box.right.roundToInt(), box.bottom.roundToInt()),
            transform,
        )
    }

    companion object {
        fun screenPath(corners: FloatArray, clip: RectPx): HitPath {
            fun point(index: Int) = listOf(corners[index].toDouble(), corners[index + 1].toDouble())
            return HitPath(clip.toRect(), false, listOf(
                HitPathM(point(0)), HitPathL(point(2)), HitPathL(point(4)), HitPathL(point(6)), HitPathZ(emptyList()),
            ))
        }

        fun mountTransformed(view: View, corners: FloatArray): MountedView? {
            val holder = view.parent as? View ?: return null
            val w = holder.width.toFloat()
            val h = holder.height.toFloat()
            val source = floatArrayOf(0f, 0f, w, 0f, w, h, 0f, h)
            val matrix = Matrix()
            if (!matrix.setPolyToPoly(source, 0, corners, 0, 4)) return null
            val parent = ViewGeometry(RectPx(0, 0, holder.width, holder.height), matrix)
            return MountedView(view, parent.child(holder, view))
        }

        private fun translated(view: View, x: Int, y: Int) =
            ViewGeometry(RectPx(x, y, x + view.width, y + view.height), null)

        fun at(view: View): ViewGeometry {
            val parent = view.parent as? View
            if (parent != null) return at(parent).child(parent, view)
            val loc = IntArray(2)
            view.getLocationOnScreen(loc)
            return translated(view, loc[0], loc[1])
        }
    }
}
