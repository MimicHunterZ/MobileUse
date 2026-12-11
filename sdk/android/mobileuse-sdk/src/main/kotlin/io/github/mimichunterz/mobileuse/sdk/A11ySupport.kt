package io.github.mimichunterz.mobileuse.sdk

import android.annotation.SuppressLint
import android.graphics.Rect as AndroidRect
import android.os.Build
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityNodeProvider
import android.widget.ProgressBar
import io.github.mimichunterz.mobileuse.core.NodeHandle
import io.github.mimichunterz.mobileuse.core.SnapshotContext
import io.github.mimichunterz.mobileuse.protocol.NodeActionKind
import io.github.mimichunterz.mobileuse.protocol.NodeState
import io.github.mimichunterz.mobileuse.protocol.NodeVisibility
import io.github.mimichunterz.mobileuse.protocol.NodeVisibilityBlocked
import io.github.mimichunterz.mobileuse.protocol.NodeVisibilityHidden
import io.github.mimichunterz.mobileuse.protocol.NodeVisibilityOffscreen
import io.github.mimichunterz.mobileuse.protocol.OffscreenDirection
import io.github.mimichunterz.mobileuse.protocol.RawNode
import io.github.mimichunterz.mobileuse.protocol.Rect
import org.lsposed.hiddenapibypass.HiddenApiBypass
import java.lang.ref.WeakReference
import java.lang.reflect.Method

/**
 * Lightweight handle for an accessibility virtual node. Holds only a [WeakReference] to its
 * [hostView] so pinning it in [io.github.mimichunterz.mobileuse.core.NodeRegistry] never leaks a View.
 */
internal class A11yVirtualNodeHandle(
    hostView: View,
    val virtualViewId: Int,
) : NodeHandle {
    private val hostRef = WeakReference(hostView)
    internal lateinit var snapshotNode: RawNode

    val hostView: View?
        get() = hostRef.get()

    override val target: Any?
        get() = hostRef.get()

    override fun describe(): RawNode = snapshotNode
}

internal data class A11yFallbackFields(
    val text: String? = null,
    val value: String? = null,
    val label: String? = null,
    val checked: Boolean? = null,
    val extraActions: List<NodeActionKind> = emptyList(),
)

internal object A11ySupport {
    private const val MAX_VIRTUAL_DEPTH = 16

    @Volatile
    private var hiddenApiChecked = false

    @Volatile
    private var getChildIdMethod: Method? = null

    /**
     * Reads accessibility fallback metadata for a real [View] only when it carries explicit
     * accessibility/range semantics, keeping normal layout views allocation-free.
     */
    fun readViewFallback(view: View): A11yFallbackFields? {
        val hasStateDesc = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && !view.stateDescription.isNullOrEmpty()
        val hasDelegate = view.accessibilityDelegate != null
        val isProgress = view is ProgressBar
        if (!hasStateDesc && !hasDelegate && !isProgress) {
            return null
        }

        val viewStateDesc = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            view.stateDescription?.toString()?.takeIf { it.isNotEmpty() }
        } else {
            null
        }
        val progressFallback = if (view is ProgressBar) "${view.progress}/${view.max}" else null

        if (!hasDelegate) {
            val resolvedValue = resolveFallbackValue(viewStateDesc, null, null, progressFallback)
            return if (resolvedValue != null) A11yFallbackFields(value = resolvedValue) else null
        }

        val info = try {
            view.createAccessibilityNodeInfo()
        } catch (_: Throwable) {
            null
        } ?: return resolveFallbackValue(viewStateDesc, null, null, progressFallback)
            ?.let { A11yFallbackFields(value = it) }

        try {
            val text = info.text?.toString()?.takeIf { it.isNotEmpty() }
            val label = info.contentDescription?.toString()?.takeIf { it.isNotEmpty() }
            val infoStateDesc = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                info.stateDescription?.toString()?.takeIf { it.isNotEmpty() }
            } else {
                null
            }
            val rangeValue = formatRangeInfo(info.rangeInfo)
            val value = resolveFallbackValue(viewStateDesc, infoStateDesc, rangeValue, progressFallback)
            val checked = if (info.isCheckable) info.isChecked else null
            val extraActions = ArrayList<NodeActionKind>(2)
            if (info.isClickable) extraActions.add(NodeActionKind.CLICK)
            if (info.isLongClickable) extraActions.add(NodeActionKind.LONG_CLICK)
            if (text == null && value == null && label == null && checked == null && extraActions.isEmpty()) {
                return null
            }
            return A11yFallbackFields(
                text = text,
                value = value,
                label = label,
                checked = checked,
                extraActions = extraActions,
            )
        } finally {
            safeRecycle(info)
        }
    }

    internal fun resolveFallbackValue(
        viewStateDescription: String?,
        infoStateDescription: String?,
        infoRangeValue: String?,
        progressFallback: String?,
    ): String? {
        return viewStateDescription ?: infoStateDescription ?: infoRangeValue ?: progressFallback
    }

    /**
     * Collects virtual children exposed by [View.getAccessibilityNodeProvider] (e.g.
     * `ExploreByTouchHelper` or custom self-drawn controls with accessibility support).
     */
    fun snapshotVirtualChildren(
        hostView: View,
        screenRect: AndroidRect,
        clipRect: AndroidRect,
        scrollBounds: AndroidRect?,
        modalBlocker: Pair<Int, String>?,
        ctx: SnapshotContext,
    ): List<RawNode> {
        val provider = try {
            hostView.accessibilityNodeProvider
        } catch (_: Throwable) {
            null
        } ?: return emptyList()

        val rootInfo = try {
            provider.createAccessibilityNodeInfo(AccessibilityNodeProvider.HOST_VIEW_ID)
        } catch (_: Throwable) {
            null
        } ?: return emptyList()

        val childIds = try {
            extractChildVirtualIds(rootInfo)
        } finally {
            safeRecycle(rootInfo)
        }
        if (childIds.isEmpty()) return emptyList()

        val visited = HashSet<Int>()
        val result = ArrayList<RawNode>(childIds.size)
        for (virtualId in childIds) {
            if (!ctx.checkBudget()) break
            snapshotVirtualNode(
                hostView = hostView,
                provider = provider,
                virtualId = virtualId,
                depth = 1,
                visited = visited,
                screenRect = screenRect,
                clipRect = clipRect,
                scrollBounds = scrollBounds,
                modalBlocker = modalBlocker,
                ctx = ctx,
            )?.let { result.add(it) }
        }
        return result
    }

    private fun snapshotVirtualNode(
        hostView: View,
        provider: AccessibilityNodeProvider,
        virtualId: Int,
        depth: Int,
        visited: MutableSet<Int>,
        screenRect: AndroidRect,
        clipRect: AndroidRect,
        scrollBounds: AndroidRect?,
        modalBlocker: Pair<Int, String>?,
        ctx: SnapshotContext,
    ): RawNode? {
        if (depth > MAX_VIRTUAL_DEPTH || !visited.add(virtualId)) return null
        val info = try {
            provider.createAccessibilityNodeInfo(virtualId)
        } catch (_: Throwable) {
            null
        } ?: return null

        val boundsRect = AndroidRect()
        val className: String
        val simpleName: String
        val text: String?
        var label: String?
        val hint: String?
        val value: String?
        val enabled: Boolean
        val checked: Boolean?
        val selected: Boolean?
        val focused: Boolean?
        val scrollable: Boolean?
        val visibleToUser: Boolean
        val actions: List<NodeActionKind>
        val childVirtualIds: List<Int>

        try {
            info.getBoundsInScreen(boundsRect)
            className = info.className?.toString()?.takeIf { it.isNotEmpty() } ?: "android.view.View"
            simpleName = className.substringAfterLast('.')
            text = info.text?.toString()?.takeIf { it.isNotEmpty() }
            label = info.contentDescription?.toString()?.takeIf { it.isNotEmpty() }
            if (label != null && label == text) label = null
            hint = info.hintText?.toString()?.takeIf { it.isNotEmpty() }
            value = (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                info.stateDescription?.toString()?.takeIf { it.isNotEmpty() }
            } else {
                null
            }) ?: formatRangeInfo(info.rangeInfo)
            enabled = info.isEnabled
            checked = if (info.isCheckable) info.isChecked else null
            selected = if (info.isSelected) true else null
            focused = if (info.isFocused || info.isAccessibilityFocused) true else null
            scrollable = if (info.isScrollable) true else null
            visibleToUser = info.isVisibleToUser

            val actionList = ArrayList<NodeActionKind>(3)
            if (info.isClickable) actionList.add(NodeActionKind.CLICK)
            if (info.isLongClickable) actionList.add(NodeActionKind.LONG_CLICK)
            if (info.isEditable) actionList.add(NodeActionKind.SET_TEXT)
            if (info.isScrollable) actionList.add(NodeActionKind.SCROLL)
            actions = actionList

            childVirtualIds = extractChildVirtualIds(info)
        } finally {
            safeRecycle(info)
        }

        val visibility: NodeVisibility? = when {
            !visibleToUser || boundsRect.width() <= 0 || boundsRect.height() <= 0 -> NodeVisibilityHidden
            !AndroidRect.intersects(boundsRect, clipRect) -> {
                val refRect = scrollBounds ?: if (clipRect.isEmpty) screenRect else clipRect
                NodeVisibilityOffscreen(direction = computeOffscreenDirection(boundsRect, refRect))
            }
            modalBlocker != null -> {
                NodeVisibilityBlocked(
                    byId = modalBlocker.first,
                    byName = modalBlocker.second,
                    inferred = true,
                )
            }
            else -> null
        }

        val hostId = ctx.registry.idFor(hostView)
        val virtualKey = "a11y:$hostId:$virtualId"
        val (assignedId, rawHandle) = ctx.registry.idForVirtual(virtualKey) {
            A11yVirtualNodeHandle(hostView, virtualId)
        }
        val handle = rawHandle as A11yVirtualNodeHandle

        val childrenNodes = if (
            childVirtualIds.isNotEmpty() &&
            visibility !is NodeVisibilityHidden &&
            ctx.checkBudget()
        ) {
            val list = ArrayList<RawNode>(childVirtualIds.size)
            for (childId in childVirtualIds) {
                if (!ctx.checkBudget()) break
                snapshotVirtualNode(
                    hostView = hostView,
                    provider = provider,
                    virtualId = childId,
                    depth = depth + 1,
                    visited = visited,
                    screenRect = screenRect,
                    clipRect = clipRect,
                    scrollBounds = scrollBounds,
                    modalBlocker = modalBlocker,
                    ctx = ctx,
                )?.let { list.add(it) }
            }
            list.takeIf { it.isNotEmpty() }
        } else {
            null
        }

        val node = RawNode(
            id = assignedId,
            className = className,
            simpleName = simpleName,
            text = text,
            label = label,
            hint = hint,
            value = value,
            bounds = Rect(
                x = boundsRect.left.toDouble(),
                y = boundsRect.top.toDouble(),
                width = boundsRect.width().toDouble(),
                height = boundsRect.height().toDouble(),
            ),
            state = NodeState(
                enabled = enabled,
                checked = checked,
                selected = selected,
                focused = focused,
                scrollable = scrollable,
            ),
            visibility = visibility,
            actions = actions,
            origin = "a11y",
            children = childrenNodes,
        )
        handle.snapshotNode = node
        return node
    }

    @SuppressLint("PrivateApi")
    private fun extractChildVirtualIds(info: AccessibilityNodeInfo): List<Int> {
        val count = info.childCount
        if (count <= 0) return emptyList()
        val method = resolveGetChildIdMethod() ?: return emptyList()
        val ids = ArrayList<Int>(count)
        for (i in 0 until count) {
            val packedId = try {
                method.invoke(info, i) as? Long
            } catch (_: Throwable) {
                null
            } ?: continue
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

    private fun computeOffscreenDirection(bounds: AndroidRect, refRect: AndroidRect): OffscreenDirection? {
        return when {
            bounds.bottom <= refRect.top -> OffscreenDirection.ABOVE
            bounds.top >= refRect.bottom -> OffscreenDirection.BELOW
            bounds.right <= refRect.left -> OffscreenDirection.LEFT
            bounds.left >= refRect.right -> OffscreenDirection.RIGHT
            else -> null
        }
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
