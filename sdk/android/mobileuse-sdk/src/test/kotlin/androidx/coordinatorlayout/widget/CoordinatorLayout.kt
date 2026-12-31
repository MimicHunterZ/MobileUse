package androidx.coordinatorlayout.widget

import android.content.Context
import android.view.MotionEvent
import android.view.ViewGroup

/**
 * JVM test stub mirroring AndroidX CoordinatorLayout's class name and onTouchEvent override.
 */
open class CoordinatorLayout(context: Context) : ViewGroup(context) {
    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) = Unit

    override fun onTouchEvent(ev: MotionEvent): Boolean = false
}
