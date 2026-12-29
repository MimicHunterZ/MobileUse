package io.github.mimichunterz.mobileuse.sdk

import android.annotation.SuppressLint
import android.graphics.Rect as AndroidRect
import android.os.Build
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityNodeProvider
import android.widget.Checkable
import android.widget.ProgressBar
import android.widget.TextView
import io.github.mimichunterz.mobileuse.core.MobileUseException
import io.github.mimichunterz.mobileuse.core.NodeHandle
import io.github.mimichunterz.mobileuse.core.PerformanceTrace
import io.github.mimichunterz.mobileuse.core.RectPx
import io.github.mimichunterz.mobileuse.core.SnapshotContext
import io.github.mimichunterz.mobileuse.core.TraversalContext
import io.github.mimichunterz.mobileuse.core.measureOwnerMetric
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.NodeVisibilityHidden
import io.github.mimichunterz.mobileuse.protocol.RawNode
import io.github.mimichunterz.mobileuse.protocol.TouchGeometry
import java.lang.ref.WeakReference
import java.lang.reflect.Method
import java.util.WeakHashMap
import org.lsposed.hiddenapibypass.HiddenApiBypass

internal class A11yVirtualNodeHandle(
    hostView: View,
    provider: AccessibilityNodeProvider,
    private val virtualViewId: Int,
) : NodeHandle {
    private val hostRef = WeakReference(hostView)
    private val providerRef = WeakReference(provider)
    override val target: Any? get() = hostRef.get()

    @Suppress("DEPRECATION")
    override fun isAlive(): Boolean {
        val host = hostRef.get()?.takeIf { it.isAttachedToWindow } ?: return false
        return runCatching {
            val provider = providerRef.get() ?: return false
            if (host.accessibilityNodeProvider !== provider) return false
            val info = provider.createAccessibilityNodeInfo(virtualViewId) ?: return false
            info.recycle()
            true
        }.getOrDefault(false)
    }
}

internal object A11ySupport {
    private val overridesNodeInfo = WeakHashMap<Class<out View>, Boolean>()

    private val legacyDelegate by lazy {
        runCatching {
            View::class.java.getDeclaredField("mAccessibilityDelegate").apply { isAccessible = true }
        }.getOrNull()
    }

    // compileSdk 35 exposes only the boolean accessor, which loses partial checks.
    private val getChecked by lazy {
        AccessibilityNodeInfo::class.java.getMethod("getChecked")
    }

    @Volatile
    private var hiddenApiChecked = false

    @Volatile
    private var getChildIdMethod: Method? = null

    fun readView(view: View, ctx: SnapshotContext): ViewFields {
        val hasProvider = view.accessibilityNodeProvider != null
        if (!hasProvider && !needsNodeInfo(view)) return readFields(view, null, emptyList())
        val trace = ctx.trace
        trace?.incrementCounter("a11yNodeInfoCalls")
        return trace.measureOwnerMetric("a11yNodeInfo") {
            readViewWithNodeInfo(view, hasProvider, ctx)
        }
    }

    private fun readViewWithNodeInfo(view: View, hasProvider: Boolean, ctx: SnapshotContext): ViewFields {
        val info = view.createAccessibilityNodeInfo()
        try {
            val childIds = if (info != null && hasProvider) {
                extractChildVirtualIds(info, ctx)
            } else emptyList()
            return readFields(view, info, childIds)
        } finally {
            if (info != null) safeRecycle(info)
        }
    }

    private fun needsNodeInfo(view: View): Boolean {
        // A custom progress description does not expose the platform's set-progress action.
        if (view is ProgressBar) return true
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            if (view.accessibilityDelegate != null) return true
        } else {
            val field = legacyDelegate ?: return true
            if (field.get(view) != null) return true
        }
        val type = view.javaClass
        return overridesNodeInfo.getOrPut(type) {
            val initialize = type.getMethod("onInitializeAccessibilityNodeInfo", AccessibilityNodeInfo::class.java)
            initialize.declaringClass != View::class.java ||
                type.getMethod("createAccessibilityNodeInfo").declaringClass != View::class.java
        }
    }

    private fun readFields(view: View?, info: AccessibilityNodeInfo?, childIds: List<Int>): ViewFields =
        ViewSemantics.read(Build.VERSION.SDK_INT, view?.let(::LiveView), info?.let(::LiveInfo), childIds)

    private class LiveView(private val view: View) : ViewReading {
        override val stateDescription get() = if (Build.VERSION.SDK_INT >= 30) view.stateDescription else null
        override val progress get() = (view as? ProgressBar)?.progress
        override val max get() = (view as ProgressBar).max
        override val isEnabled get() = view.isEnabled
        override val isChecked get() = (view as? Checkable)?.isChecked
        override val isSelected get() = view.isSelected
        override val isFocused get() = view.isFocused
        override val isScrollContainer get() = view.isScrollContainer
        override val isClickable get() = view.isClickable
        override val isLongClickable get() = view.isLongClickable
        override val hasEditableBuffer get() = (view as? TextView)?.editableText != null
        override val hasKeyListener get() = (view as TextView).keyListener != null
        override val text get() = (view as? TextView)?.text
        override val hint get() = (view as? TextView)?.hint
        override fun onCheckIsTextEditor() = view.onCheckIsTextEditor()
        override fun canScrollVertically(direction: Int) = view.canScrollVertically(direction)
        override fun canScrollHorizontally(direction: Int) = view.canScrollHorizontally(direction)
    }

    private class LiveInfo(private val info: AccessibilityNodeInfo) : AccessibilityReading {
        override val stateDescription get() = if (Build.VERSION.SDK_INT >= 30) info.stateDescription else null
        override val rangeCurrent get() = info.rangeInfo?.current
        override val rangeMax get() = info.rangeInfo.max
        override val isEnabled get() = info.isEnabled
        override val isCheckable get() = info.isCheckable
        override val checkedState get() = getChecked.invoke(info) as Int
        override val isChecked get() = info.isChecked
        override val isScrollable get() = info.isScrollable
        override val isSelected get() = info.isSelected
        override val isFocused get() = info.isFocused
        override val isAccessibilityFocused get() = info.isAccessibilityFocused
        override val isClickable get() = info.isClickable
        override val isLongClickable get() = info.isLongClickable
        override val isEditable get() = info.isEditable
        override val text get() = info.text
        override val isShowingHintText get() = Build.VERSION.SDK_INT >= 26 && info.isShowingHintText
        override val hintText get() = if (Build.VERSION.SDK_INT >= 26) info.hintText else null
        override val contentDescription get() = info.contentDescription
        override val actionCount get() = info.actionList.size
        override fun actionId(index: Int) = info.actionList[index].id
    }

    private data class Pending(val id: Int, val destination: MutableList<RawNode>)

    fun snapshotVirtualChildren(
        hostView: View,
        childIds: List<Int>,
        traversal: TraversalContext,
        ctx: SnapshotContext,
    ): List<RawNode> {
        if (childIds.isEmpty()) return emptyList()
        val trace = ctx.trace
        return trace.measureOwnerMetric("a11yVirtual") {
            snapshotVirtualChildrenInternal(hostView, childIds, traversal, ctx, trace)
        }
    }

    private fun snapshotVirtualChildrenInternal(
        hostView: View,
        childIds: List<Int>,
        traversal: TraversalContext,
        ctx: SnapshotContext,
        trace: PerformanceTrace?,
    ): List<RawNode> {
        val provider = checkNotNull(hostView.accessibilityNodeProvider)
        val visited = HashSet<Int>()
        val result = ArrayList<RawNode>(childIds.size)
        val pending = ArrayDeque<Pending>()
        for (id in childIds.asReversed()) pending.add(Pending(id, result))
        while (pending.isNotEmpty()) {
            ctx.checkActive()
            val (virtualId, destination) = pending.removeLast()
            if (!visited.add(virtualId)) continue
            val info = checkNotNull(provider.createAccessibilityNodeInfo(virtualId)) {
                "Missing accessibility child $virtualId"
            }
            try {
                val rect = AndroidRect()
                info.getBoundsInScreen(rect)
                val bounds = RectPx(rect.left, rect.top, rect.right, rect.bottom)
                val fields = readFields(null, info, extractChildVirtualIds(info, ctx))
                val visibility = if (info.isVisibleToUser) {
                    traversal.visibility(bounds, fields.actions.isNotEmpty(), ctx.registry)
                } else NodeVisibilityHidden
                val className = info.className?.toString()?.takeIf { it.isNotEmpty() } ?: "android.view.View"
                val children = if (fields.childIds.isNotEmpty() && visibility !is NodeVisibilityHidden) {
                    val nodes = ArrayList<RawNode>(fields.childIds.size)
                    for (id in fields.childIds.asReversed()) pending.add(Pending(id, nodes))
                    nodes
                } else null
                val touch = traversal.touchBounds(bounds.intersect(traversal.clipRect))
                val clip = traversal.rectangularClip(bounds, touch)
                destination.add(RawNode(
                    id = ctx.registry.idForVirtualObject(
                        "a11y", hostView, provider, virtualId.toString(), isRoot = false,
                    ) {
                        A11yVirtualNodeHandle(hostView, provider, virtualId)
                    },
                    className = className,
                    simpleName = className.substringAfterLast('.'),
                    text = fields.text,
                    label = fields.label?.takeUnless { it == fields.text },
                    hint = fields.hint,
                    value = fields.value,
                    bounds = bounds.toRect(),
                    state = fields.state,
                    visibility = visibility,
                    actions = fields.actions,
                    origin = "a11y",
                    touch = clip?.let { TouchGeometry(clip = it) },
                    children = children,
                ))
            } finally {
                safeRecycle(info)
            }
        }
        trace?.incrementCounter("a11yVirtualNodes", visited.size)
        return result
    }

    private fun SnapshotContext.checkActive() {
        if (!isActive()) throw MobileUseException(ErrorCode.TIMEOUT, "Capture cancelled")
    }

    @SuppressLint("PrivateApi")
    private fun extractChildVirtualIds(info: AccessibilityNodeInfo, ctx: SnapshotContext): List<Int> {
        val count = info.childCount
        if (count <= 0) return emptyList()
        val method = checkNotNull(resolveGetChildIdMethod()) { "Cannot enumerate accessibility children" }
        val ids = ArrayList<Int>(count)
        for (i in 0 until count) {
            ctx.checkActive()
            val packedId = method.invoke(info, i) as Long
            // In Android AccessibilityNodeInfo, the upper 32 bits store the virtual descendant id.
            val virtualId = (packedId ushr 32).toInt()
            if (virtualId != AccessibilityNodeProvider.HOST_VIEW_ID) {
                ids.add(virtualId)
            }
        }
        return ids
    }

    @SuppressLint("PrivateApi")
    private fun resolveGetChildIdMethod(): Method? {
        if (!hiddenApiChecked) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                try {
                    HiddenApiBypass.addHiddenApiExemptions(
                        "Landroid/view/accessibility/AccessibilityNodeInfo;",
                    )
                } catch (_: Throwable) {
                    // Best effort
                }
            }
            getChildIdMethod = try {
                AccessibilityNodeInfo::class.java
                    .getDeclaredMethod("getChildId", Int::class.javaPrimitiveType)
                    .apply { isAccessible = true }
            } catch (_: Throwable) {
                null
            }
            hiddenApiChecked = true
        }
        return getChildIdMethod
    }

    @Suppress("DEPRECATION")
    private fun safeRecycle(info: AccessibilityNodeInfo) {
        try {
            info.recycle()
        } catch (_: Throwable) {
            // No-op on newer Android versions
        }
    }
}
