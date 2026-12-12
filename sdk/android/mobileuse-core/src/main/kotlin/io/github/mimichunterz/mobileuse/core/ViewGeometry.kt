package io.github.mimichunterz.mobileuse.core

import android.graphics.Matrix
import android.graphics.RectF
import android.view.View
import kotlin.math.roundToInt

public class MountedView(val view: View, val geometry: ViewGeometry)

public class ViewGeometry private constructor(val bounds: RectPx, private val matrix: Matrix?) {
    fun map(rect: RectF): RectPx {
        val box = RectF(rect)
        if (matrix == null) box.offset(bounds.left.toFloat(), bounds.top.toFloat()) else matrix.mapRect(box)
        return RectPx(box.left.roundToInt(), box.top.roundToInt(), box.right.roundToInt(), box.bottom.roundToInt())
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
