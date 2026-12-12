package io.github.mimichunterz.mobileuse.sdk

import android.graphics.Matrix
import android.graphics.RectF
import android.view.View
import io.github.mimichunterz.mobileuse.core.RectPx
import kotlin.math.roundToInt

internal class ViewGeometry private constructor(val bounds: RectPx, private val matrix: Matrix?) {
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
