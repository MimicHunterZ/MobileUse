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
import io.github.mimichunterz.mobileuse.protocol.NodeActionKind
import io.github.mimichunterz.mobileuse.protocol.NodeState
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

internal data class ViewFields(
    val text: String?,
    val value: String?,
    val label: String?,
    val hint: String?,
    val state: NodeState,
    val actions: List<NodeActionKind>,
    val childIds: List<Int>,
)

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

    private fun readFields(view: View?, info: AccessibilityNodeInfo?, childIds: List<Int>): ViewFields {
        val viewState = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) view?.stateDescription?.toString()?.ifEmpty { null } else null
        val infoState = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) info?.stateDescription?.toString()?.ifEmpty { null } else null
        val progress = if (view is ProgressBar) "${view.progress}/${view.max}" else null
        val value = resolveFallbackValue(viewState, infoState, formatRangeInfo(info?.rangeInfo), progress)
        val enabled = view?.isEnabled != false && info?.isEnabled != false
        val checked = when {
            info?.isCheckable == true && Build.VERSION.SDK_INT >= 36 -> when (getChecked.invoke(info)) {
                0 -> false
                1 -> true
                else -> null
            }
            view is Checkable -> view.isChecked
            info?.isCheckable == true -> info.isChecked
            else -> null
        }
        val canScroll = (view != null && (view.canScrollVertically(1) || view.canScrollVertically(-1) ||
            view.canScrollHorizontally(1) || view.canScrollHorizontally(-1))) ||
            info?.actionList?.any { isScrollAction(it.id, info) } == true
        val scrollable = canScroll || view?.isScrollContainer == true || info?.isScrollable == true
        val state = NodeState(
            enabled = enabled,
            checked = checked,
            selected = true.takeIf { view?.isSelected == true || info?.isSelected == true },
            focused = true.takeIf { view?.isFocused == true || info?.isFocused == true ||
                (view == null && info?.isAccessibilityFocused == true) },
            scrollable = true.takeIf { scrollable },
        )
        val actions = buildList {
            if (!enabled) return@buildList
            if (view?.isClickable == true || info?.isClickable == true || info.hasAction(AccessibilityNodeInfo.ACTION_CLICK)) {
                add(NodeActionKind.CLICK)
            }
            if (view?.isLongClickable == true || info?.isLongClickable == true || info.hasAction(AccessibilityNodeInfo.ACTION_LONG_CLICK)) {
                add(NodeActionKind.LONG_CLICK)
            }
            // A read-only TextView can keep an editable buffer and advertise ACTION_SET_TEXT.
            val editable = if (view is TextView && view.editableText != null) {
                view.onCheckIsTextEditor() && view.keyListener != null
            } else {
                info?.isEditable == true || info.hasAction(AccessibilityNodeInfo.ACTION_SET_TEXT) || view?.onCheckIsTextEditor() == true
            }
            if (editable) add(NodeActionKind.SET_TEXT)
            if (canScroll) add(NodeActionKind.SCROLL)
            if (info.hasAction(android.R.id.accessibilityActionSetProgress)) add(NodeActionKind.SET_PROGRESS)
            if (info.hasAction(AccessibilityNodeInfo.ACTION_EXPAND)) add(NodeActionKind.EXPAND)
            if (info.hasAction(AccessibilityNodeInfo.ACTION_COLLAPSE)) add(NodeActionKind.COLLAPSE)
            if (info.hasAction(AccessibilityNodeInfo.ACTION_DISMISS)) add(NodeActionKind.DISMISS)
        }
        val infoText = info?.text?.toString()?.takeIf { it.isNotEmpty() }
        val showingHint: Boolean
        val hint: String?
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            showingHint = info?.isShowingHintText == true
            hint = info?.hintText?.toString()?.takeIf { it.isNotEmpty() }
        } else {
            showingHint = infoText != null && view is TextView && view.text.isNullOrEmpty() &&
                !view.hint.isNullOrEmpty() && infoText == view.hint.toString()
            hint = null
        }
        val text = infoText?.takeIf { !showingHint }
        val label = info?.contentDescription?.toString()?.takeIf { it.isNotEmpty() }
        return ViewFields(text, value, label, hint, state, actions, childIds)
    }

    private fun AccessibilityNodeInfo?.hasAction(id: Int) = this?.actionList?.any { it.id == id } == true

    private fun isScrollAction(id: Int, info: AccessibilityNodeInfo): Boolean = when (id) {
        // Range controls also use forward/backward to adjust their value.
        AccessibilityNodeInfo.ACTION_SCROLL_FORWARD,
        AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD -> info.isScrollable || info.rangeInfo == null
        android.R.id.accessibilityActionScrollUp,
        android.R.id.accessibilityActionScrollDown,
        android.R.id.accessibilityActionScrollLeft,
        android.R.id.accessibilityActionScrollRight,
        android.R.id.accessibilityActionScrollToPosition,
        android.R.id.accessibilityActionScrollInDirection,
        android.R.id.accessibilityActionPageLeft,
        android.R.id.accessibilityActionPageRight,
        android.R.id.accessibilityActionPageUp,
        android.R.id.accessibilityActionPageDown -> true
        else -> false
    }

    internal fun resolveFallbackValue(
        viewStateDescription: String?,
        infoStateDescription: String?,
        infoRangeValue: String?,
        progressFallback: String?,
    ): String? {
        return viewStateDescription ?: infoStateDescription ?: infoRangeValue ?: progressFallback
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
        for (id in childIds.asReversed()) pending.addLast(Pending(id, result))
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
                    for (id in fields.childIds.asReversed()) pending.addLast(Pending(id, nodes))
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

    private fun formatRangeInfo(range: AccessibilityNodeInfo.RangeInfo?): String? {
        if (range == null) return null
        val cur = formatNumber(range.current)
        val max = formatNumber(range.max)
        return "$cur/$max"
    }

    private fun formatNumber(v: Float): String {
        val asInt = v.toInt()
        return if (v == asInt.toFloat()) asInt.toString() else v.toString()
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
