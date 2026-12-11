package io.github.mimichunterz.mobileuse.sdk

import android.app.Activity
import android.view.View
import io.github.mimichunterz.mobileuse.core.ForegroundTracker
import io.github.mimichunterz.mobileuse.core.NodeRegistry
import io.github.mimichunterz.mobileuse.protocol.PageNode

/**
 * Collects active page controllers (Activity and visible AndroidX Fragment hierarchy) into
 * platform-neutral [PageNode] entries sharing [NodeRegistry] ids with the View tree.
 */
internal object PageCollector {
    fun collect(tracker: ForegroundTracker, registry: NodeRegistry): List<PageNode>? {
        val pages = ArrayList<PageNode>()
        for (activity in tracker.liveActivities()) {
            val decorView = activity.window?.decorView ?: continue
            val rootViewId = registry.existingIdFor(decorView) ?: continue
            val fragments = collectSupportFragments(activity, registry)
            pages.add(
                PageNode(
                    id = registry.idFor(activity),
                    className = activity.javaClass.name,
                    simpleName = ViewProvider.resolveSimpleName(activity.javaClass),
                    rootId = rootViewId,
                    children = fragments.takeIf { it.isNotEmpty() },
                ),
            )
        }
        return pages.takeIf { it.isNotEmpty() }
    }

    private fun collectSupportFragments(activity: Activity, registry: NodeRegistry): List<PageNode> {
        val fm = invokeNoArg(activity, "getSupportFragmentManager") ?: return emptyList()
        return collectFromFragmentManager(fm, registry)
    }

    private fun collectFromFragmentManager(fm: Any, registry: NodeRegistry): List<PageNode> {
        val rawFragments = invokeNoArg(fm, "getFragments") as? List<*> ?: return emptyList()
        val result = ArrayList<PageNode>()
        for (fragment in rawFragments) {
            if (fragment == null) continue
            val isAdded = invokeNoArg(fragment, "isAdded") as? Boolean ?: false
            val isHidden = invokeNoArg(fragment, "isHidden") as? Boolean ?: false
            if (!isAdded || isHidden) continue

            val view = invokeNoArg(fragment, "getView") as? View
            val hasVisibleRoot = view != null && view.isAttachedToWindow && view.visibility == View.VISIBLE
            val rootViewId = if (hasVisibleRoot) registry.existingIdFor(view) else null
            val childFm = invokeNoArg(fragment, "getChildFragmentManager")
            val childPages = if (childFm != null) collectFromFragmentManager(childFm, registry) else emptyList()

            if (rootViewId == null && childPages.isEmpty()) {
                continue
            }

            result.add(
                PageNode(
                    id = registry.idFor(fragment),
                    className = fragment.javaClass.name,
                    simpleName = ViewProvider.resolveSimpleName(fragment.javaClass),
                    rootId = rootViewId,
                    children = childPages.takeIf { it.isNotEmpty() },
                ),
            )
        }
        return result
    }

    private fun invokeNoArg(target: Any, methodName: String): Any? {
        return try {
            target.javaClass.getMethod(methodName).invoke(target)
        } catch (_: Throwable) {
            null
        }
    }
}
