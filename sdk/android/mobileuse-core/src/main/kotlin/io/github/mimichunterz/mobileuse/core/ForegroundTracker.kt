package io.github.mimichunterz.mobileuse.core

import android.app.Activity
import android.app.Application
import android.os.Bundle
import java.lang.ref.WeakReference
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

class ForegroundTracker : Application.ActivityLifecycleCallbacks {
    private var startedCount = 0
    private val foregroundState = MutableStateFlow(false)
    internal val foreground: StateFlow<Boolean> = foregroundState
    private val activities = CopyOnWriteArrayList<WeakReference<Activity>>()
    @Volatile
    private var topResumed: WeakReference<Activity>? = null

    val isForeground: Boolean
        get() = foregroundState.value

    fun topActivity(): Activity? {
        val resumed = topResumed?.get()
        if (resumed != null && !resumed.isFinishing && !resumed.isDestroyed) {
            return resumed
        }
        return liveActivities().lastOrNull()
    }

    fun liveActivities(): List<Activity> {
        val alive = ArrayList<Activity>()
        val stale = ArrayList<WeakReference<Activity>>()
        for (ref in activities) {
            val act = ref.get()
            if (act == null || act.isDestroyed) {
                stale.add(ref)
            } else {
                alive.add(act)
            }
        }
        if (stale.isNotEmpty()) {
            activities.removeAll(stale.toSet())
        }
        return alive
    }

    override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {
        activities.add(WeakReference(activity))
    }

    override fun onActivityStarted(activity: Activity) {
        startedCount++
        foregroundState.value = true
    }

    override fun onActivityResumed(activity: Activity) {
        topResumed = WeakReference(activity)
    }

    override fun onActivityPaused(activity: Activity) {
        if (topResumed?.get() === activity) {
            topResumed = null
        }
    }

    override fun onActivityStopped(activity: Activity) {
        startedCount = (startedCount - 1).coerceAtLeast(0)
        foregroundState.value = startedCount > 0
    }

    override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}

    override fun onActivityDestroyed(activity: Activity) {
        activities.removeAll { it.get() == null || it.get() === activity }
        if (topResumed?.get() === activity) {
            topResumed = null
        }
    }
}
