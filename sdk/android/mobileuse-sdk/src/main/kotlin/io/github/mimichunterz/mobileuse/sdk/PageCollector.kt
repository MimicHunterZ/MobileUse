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
    class Page(val owner: Any, val root: Any?, val children: List<Page>) {
        fun resolve(registry: NodeRegistry): PageNode? {
            val rootId = root?.let(registry::existingIdFor)
            val nested = children.mapNotNull { it.resolve(registry) }
            if (rootId == null && nested.isEmpty()) return null
            return PageNode(
                id = registry.idFor(owner),
                className = owner.javaClass.name,
                simpleName = ViewProvider.resolveSimpleName(owner.javaClass),
                rootId = rootId,
                children = nested.takeIf { it.isNotEmpty() },
            )
        }
    }

    fun isLivePage(owner: Any, tracker: ForegroundTracker): Boolean {
        val activity = when {
            owner is Activity -> owner
            invokeNoArg(owner, "isAdded") == true -> invokeNoArg(owner, "getActivity") as? Activity
            else -> null
        } ?: return false
        return tracker.liveActivities().any { it === activity }
    }

    fun collect(tracker: ForegroundTracker, registry: NodeRegistry): List<Page> {
        val pages = ArrayList<Page>()
        for (activity in tracker.liveActivities()) {
            val decorView = activity.window?.decorView ?: continue
            if (registry.existingIdFor(decorView) == null) continue
            val fm = invokeNoArg(activity, "getSupportFragmentManager")
            pages.add(Page(activity, decorView, fm?.let(::collectFromFragmentManager).orEmpty()))
        }
        return pages
    }

    private fun collectFromFragmentManager(fm: Any): List<Page> {
        val rawFragments = invokeNoArg(fm, "getFragments") as? List<*> ?: return emptyList()
        val result = ArrayList<Page>()
        for (fragment in rawFragments) {
            if (fragment == null) continue
            val isAdded = invokeNoArg(fragment, "isAdded") as? Boolean ?: false
            val isHidden = invokeNoArg(fragment, "isHidden") as? Boolean ?: false
            if (!isAdded || isHidden) continue

            val view = invokeNoArg(fragment, "getView") as? View
            val root = view?.takeIf { it.isAttachedToWindow && it.visibility == View.VISIBLE }
            val childFm = invokeNoArg(fragment, "getChildFragmentManager")
            val children = childFm?.let(::collectFromFragmentManager).orEmpty()
            if (root != null || children.isNotEmpty()) result.add(Page(fragment, root, children))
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
