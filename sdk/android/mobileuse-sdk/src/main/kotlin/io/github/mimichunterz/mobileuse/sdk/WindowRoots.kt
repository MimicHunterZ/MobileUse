package io.github.mimichunterz.mobileuse.sdk

import android.annotation.SuppressLint
import android.os.Build
import android.util.Log
import android.view.View
import android.view.WindowManager
import io.github.mimichunterz.mobileuse.core.ForegroundTracker
import org.lsposed.hiddenapibypass.HiddenApiBypass

internal object WindowRoots {
    @Volatile
    private var hiddenApiExempted = false

    @SuppressLint("PrivateApi")
    fun activeWindowRoots(tracker: ForegroundTracker): List<View> {
        ensureHiddenApiExemption()
        val reflected = try {
            val wmgClass = Class.forName("android.view.WindowManagerGlobal")
            val getInstance = wmgClass.getMethod("getInstance")
            val instance = getInstance.invoke(null)
            val mViewsField = wmgClass.getDeclaredField("mViews")
            mViewsField.isAccessible = true
            @Suppress("UNCHECKED_CAST")
            val views = mViewsField.get(instance) as? List<View>
            views?.filter { it.isAttachedToWindow && it.visibility == View.VISIBLE && it.width > 0 && it.height > 0 }
        } catch (t: Throwable) {
            Log.w("MobileUseWindows", "WindowManagerGlobal reflection failed, falling back to Activity tracker", t)
            null
        }

        if (!reflected.isNullOrEmpty()) {
            return reflected.sortedBy { (it.layoutParams as? WindowManager.LayoutParams)?.type ?: 0 }
        }

        // Fallback to ActivityLifecycleCallbacks tracked windows if reflection fails on custom ROMs
        return tracker.liveActivities()
            .mapNotNull { it.window?.decorView }
            .filter { it.isAttachedToWindow && it.visibility == View.VISIBLE && it.width > 0 && it.height > 0 }
    }

    fun touchable(root: View): Boolean {
        val flags = (root.layoutParams as? WindowManager.LayoutParams)?.flags ?: return false
        return flags and WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE == 0
    }

    fun isModalWindow(root: View): Boolean {
        val lp = root.layoutParams as? WindowManager.LayoutParams ?: return false
        val excluded = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
        return touchable(root) && lp.flags and excluded == 0
    }

    private fun ensureHiddenApiExemption() {
        if (hiddenApiExempted) return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            try {
                HiddenApiBypass.addHiddenApiExemptions(
                    "Landroid/view/WindowManagerGlobal;",
                    "Landroid/view/ViewGroup;",
                    "Landroid/view/View;",
                    "Landroid/view/View\$ListenerInfo;",
                )
            } catch (_: Throwable) {
                // Best effort; fallback handles failure gracefully
            }
        }
        hiddenApiExempted = true
    }
}
