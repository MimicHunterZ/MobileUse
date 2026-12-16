package io.github.mimichunterz.mobileuse.sdk

import android.graphics.Matrix
import android.graphics.Path
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Region
import android.graphics.RegionIterator
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import io.github.mimichunterz.mobileuse.core.MobileUseException
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.Point
import kotlin.math.ceil
import kotlin.math.min

internal class TapArea(private val screen: Rect) {
    private class Frame(val view: View, val transform: Matrix, val area: Region, val exact: Boolean) {
        fun accepts(point: Point): Boolean {
            if (exact) return true
            val inverse = Matrix()
            if (!transform.invert(inverse)) return false
            val local = floatArrayOf(point.x.toFloat(), point.y.toFloat())
            inverse.mapPoints(local)
            return local[0] >= 0 && local[0] < view.width && local[1] >= 0 && local[1] < view.height
        }

        fun child(child: View): Frame {
            val matrix = Matrix(transform)
            matrix.preTranslate((child.left - view.scrollX).toFloat(), (child.top - view.scrollY).toFloat())
            matrix.preConcat(child.matrix)
            val clip = Region(area)
            if (view is ViewGroup && view.clipToPadding) {
                val padding = Rect(
                    view.paddingLeft, view.paddingTop,
                    view.width - view.paddingRight, view.height - view.paddingBottom,
                )
                clip.intersectLocal(transform, padding)
            }
            clip.intersectLocal(matrix, Rect(0, 0, child.width, child.height))
            child.clipBounds?.let { clip.intersectLocal(matrix, it) }
            return Frame(child, matrix, clip, exact && child.matrix.isIdentity)
        }
    }

    private val preferred = Region()

    fun select(path: List<View>, viewport: Rect, above: List<View>, keyboard: List<Rect>): Point {
        val root = path.first()
        val origin = IntArray(2)
        root.getLocationOnScreen(origin)
        val matrix = Matrix().apply { setTranslate(origin[0].toFloat(), origin[1].toFloat()) }
        val clip = Region(screen)
        clip.intersectLocal(matrix, Rect(0, 0, root.width, root.height))
        root.clipBounds?.let { clip.intersectLocal(matrix, it) }
        val frames = path.drop(1).runningFold(Frame(root, matrix, clip, root.matrix.isIdentity)) { parent, child ->
            parent.child(child)
        }
        val target = frames.last()
        if (target.area.isEmpty) {
            val mapped = RectF(0f, 0f, target.view.width.toFloat(), target.view.height.toFloat())
            target.transform.mapRect(mapped)
            val parent = frames.getOrNull(frames.lastIndex - 1)
            if (parent != null && RectF.intersects(mapped, RectF(parent.area.bounds)) &&
                frames.any { !it.transform.rectStaysRect() }
            ) {
                throw MobileUseException(ErrorCode.UNSUPPORTED, "Cannot resolve transformed target")
            }
            throw MobileUseException(ErrorCode.OFFSCREEN, "View is outside its ancestor viewport or screen")
        }
        if (above.any { it.hasWindowFocus() && WindowRoots.isModalWindow(it) }) {
            throw MobileUseException(ErrorCode.NOT_HITTABLE, "A focused modal window blocks the target window")
        }
        if (viewport.isEmpty) {
            throw MobileUseException(ErrorCode.UNSUPPORTED, "Missing touch viewport")
        }
        val valid = Region(target.area)
        if (!valid.op(viewport, Region.Op.INTERSECT)) {
            throw MobileUseException(ErrorCode.NOT_HITTABLE, "System insets exclude the View from the touch viewport $viewport")
        }
        for (rect in keyboard) {
            if (!valid.op(rect, Region.Op.DIFFERENCE)) {
                throw MobileUseException(ErrorCode.NOT_HITTABLE, "Keyboard excludes the entire target: $keyboard")
            }
        }
        for (window in above) {
            val xy = IntArray(2)
            window.getLocationOnScreen(xy)
            val bounds = Rect(xy[0], xy[1], xy[0] + window.width, xy[1] + window.height)
            if (!valid.op(bounds, Region.Op.DIFFERENCE)) {
                throw MobileUseException(ErrorCode.UNSUPPORTED, "No clear point outside other touch windows")
            }
        }
        preferred.set(valid)
        for (i in 1 until frames.size) {
            val parent = frames[i - 1]
            val branch = frames[i]
            val group = parent.view as ViewGroup
            val order = group.touchOrder()
            for (position in order.indices.reversed()) {
                val sibling = group.getChildAt(order[position])
                if (sibling === branch.view) break
                avoid(parent, sibling)
            }
        }
        val group = target.view
        if (group is ViewGroup) {
            for (i in 0 until group.childCount) avoid(target, group.getChildAt(i))
        }
        val point = if (preferred.isEmpty) valid.centerInside() else preferred.interiorPoint()
        if (!frames.all { it.accepts(point) }) {
            throw MobileUseException(ErrorCode.UNSUPPORTED, "Cannot verify the transformed touch point")
        }
        return point
    }

    private fun avoid(parent: Frame, child: View) {
        if (preferred.isEmpty || child.visibility != View.VISIBLE || child.width <= 0 || child.height <= 0) return
        val frame = parent.child(child)
        if (frame.area.isEmpty || frame.area.quickReject(preferred)) return
        val clickable = child.isClickable || child.isLongClickable || child.isContextClickable
        val dispatch = child.javaClass.getMethod("dispatchTouchEvent", MotionEvent::class.java).declaringClass
        val touch = child.javaClass.getMethod("onTouchEvent", MotionEvent::class.java).declaringClass
        val listener = TouchListenerLookup.hasListener(child)
        if (clickable || listener || dispatch.classLoader !== View::class.java.classLoader ||
            touch.classLoader !== View::class.java.classLoader
        ) {
            preferred.op(frame.area, Region.Op.DIFFERENCE)
            return
        }
        if (child is ViewGroup) {
            for (i in 0 until child.childCount) avoid(frame, child.getChildAt(i))
        }
    }
}

private fun Region.centerInside(): Point {
    val x = bounds.centerX()
    val y = bounds.centerY()
    return if (contains(x, y)) Point(x.toDouble(), y.toDouble()) else interiorPoint()
}

private fun Region.intersectLocal(matrix: Matrix, rect: Rect) {
    if (rect.isEmpty) {
        setEmpty()
        return
    }
    val box = RectF(rect)
    if (matrix.mapRect(box)) {
        // Integer touch positions satisfy left <= x < right, including fractional translations.
        val pixels = Rect(
            ceil(box.left).toInt(), ceil(box.top).toInt(),
            ceil(box.right).toInt(), ceil(box.bottom).toInt(),
        )
        op(pixels, Region.Op.INTERSECT)
        return
    }
    val polygon = Path().apply {
        addRect(RectF(rect), Path.Direction.CW)
        transform(matrix)
    }
    val clipped = Region()
    clipped.setPath(polygon, this)
    set(clipped)
}

private fun Region.interiorPoint(): Point {
    val iterator = RegionIterator(this)
    val rect = Rect()
    val best = Rect()
    while (iterator.next(rect)) {
        val span = min(rect.width(), rect.height())
        val previous = min(best.width(), best.height())
        if (span > previous || span == previous && rect.width() * rect.height() > best.width() * best.height()) {
            best.set(rect)
        }
    }
    // A rotated rectangle can consist of many thin scan lines. Check the entire central square.
    val box = bounds
    val x = box.centerX()
    val y = box.centerY()
    val radius = min(best.width(), best.height()) / 2 + 1
    if (contains(x, y) && !Region(x - radius, y - radius, x + radius + 1, y + radius + 1)
            .op(this, Region.Op.DIFFERENCE)
    ) {
        return Point(x.toDouble(), y.toDouble())
    }
    return Point(best.centerX().toDouble(), best.centerY().toDouble())
}

private object ChildOrder {
    val enabled = ViewGroup::class.java.getDeclaredMethod("isChildrenDrawingOrderEnabled").apply { isAccessible = true }
    val index = ViewGroup::class.java.getDeclaredMethod("getChildDrawingOrder", Int::class.javaPrimitiveType, Int::class.javaPrimitiveType).apply { isAccessible = true }
}

internal fun ViewGroup.touchOrder(): IntArray = try {
    if (childCount > 1 && ChildOrder.enabled.invoke(this) == true) {
        (0 until childCount).map { ChildOrder.index.invoke(this, childCount, it) as Int }
            .sortedBy { getChildAt(it).z }.toIntArray()
    } else {
        ViewProvider.orderIndicesByDrawZ(FloatArray(childCount) { getChildAt(it).z })
    }
} catch (_: ReflectiveOperationException) {
    throw MobileUseException(ErrorCode.UNSUPPORTED, "Cannot establish child touch order")
}
