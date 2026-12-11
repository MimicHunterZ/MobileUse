package io.github.mimichunterz.mobileuse.sdk

import android.graphics.Rect as AndroidRect
import android.view.View
import android.view.ViewGroup
import android.widget.AbsListView
import android.widget.CompoundButton
import android.widget.EditText
import android.widget.HorizontalScrollView
import android.widget.ScrollView
import android.widget.TextView
import io.github.mimichunterz.mobileuse.core.NodeAdapter
import io.github.mimichunterz.mobileuse.core.NodeHandle
import io.github.mimichunterz.mobileuse.core.NodeMetadataBuilder
import io.github.mimichunterz.mobileuse.core.NodeProvider
import io.github.mimichunterz.mobileuse.core.ScreenHelper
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

/**
 * @param delegates providers for other UI frameworks embedded in the View tree, highest priority first.
 */
internal class ViewProvider(
    private val delegates: List<NodeProvider>,
    private val adapters: List<NodeAdapter<*>>,
) : NodeProvider {
    override val id: String = "view"
    override val priority: Int = 0

    override fun claims(host: Any): Boolean = host is View

    override fun snapshot(mount: Any, ctx: SnapshotContext): RawNode? {
        val view = mount as? View ?: return null
        val screenRect = computeScreenRect(view)
        return snapshotView(
            view = view,
            ctx = ctx,
            screenRect = screenRect,
            clipRect = screenRect,
            scrollBounds = null,
            accumulatedAlpha = 1.0f,
            modalBlocker = null,
            overlayBlockers = emptyList(),
        )
    }

    fun snapshotWindow(
        root: View,
        ctx: SnapshotContext,
        screenRect: AndroidRect,
        modalBlocker: Pair<Int, String>?,
    ): RawNode {
        return snapshotView(
            view = root,
            ctx = ctx,
            screenRect = screenRect,
            clipRect = screenRect,
            scrollBounds = null,
            accumulatedAlpha = 1.0f,
            modalBlocker = modalBlocker,
            overlayBlockers = emptyList(),
        )
    }

    fun snapshotSubtree(
        targetView: View,
        ctx: SnapshotContext,
        screenRect: AndroidRect,
        modalBlocker: Pair<Int, String>?,
    ): RawNode {
        // Walk the parent chain up to the window root so clipRect, alpha, scrollBounds,
        // and ancestor-level overlay blockers are faithfully reconstructed top-down.
        val path = ArrayList<View>()
        var current: View? = targetView
        while (current != null) {
            path.add(current)
            current = current.parent as? View
        }

        var clipRect = AndroidRect(screenRect)
        var accumulatedAlpha = 1.0f
        var scrollBounds: AndroidRect? = null
        var overlayBlockers: List<View> = emptyList()
        val loc = IntArray(2)

        for (i in path.lastIndex downTo 1) {
            val ancestor = path[i]
            val childOnPath = path[i - 1]
            ancestor.getLocationOnScreen(loc)
            val ancestorBounds = AndroidRect(
                loc[0],
                loc[1],
                loc[0] + ancestor.width,
                loc[1] + ancestor.height,
            )
            accumulatedAlpha = if (ancestor.visibility != View.VISIBLE) {
                0f
            } else {
                accumulatedAlpha * ancestor.alpha
            }
            if (ancestor is ViewGroup) {
                if (ancestor.clipChildren) {
                    clipRect = intersectRect(clipRect, ancestorBounds)
                }
                val localBlockers = collectBlockersAboveChild(ancestor, childOnPath)
                if (localBlockers.isNotEmpty()) {
                    overlayBlockers = if (overlayBlockers.isEmpty()) {
                        localBlockers
                    } else {
                        localBlockers + overlayBlockers
                    }
                }
            }
            if (isScrollableView(ancestor)) {
                scrollBounds = ancestorBounds
            }
        }

        return snapshotView(
            view = targetView,
            ctx = ctx,
            screenRect = screenRect,
            clipRect = clipRect,
            scrollBounds = scrollBounds,
            accumulatedAlpha = accumulatedAlpha,
            modalBlocker = modalBlocker,
            overlayBlockers = overlayBlockers,
        )
    }

    fun snapshotVirtualTarget(
        target: Any,
        fallbackBounds: AndroidRect,
        ctx: SnapshotContext,
    ): RawNode {
        return snapshotVirtualNode(
            target = target,
            parentBounds = fallbackBounds,
            parentVisibility = null,
            ctx = ctx,
        )
    }

    override fun resolve(localKey: String): NodeHandle? = null

    private fun snapshotView(
        view: View,
        ctx: SnapshotContext,
        screenRect: AndroidRect,
        clipRect: AndroidRect,
        scrollBounds: AndroidRect?,
        accumulatedAlpha: Float,
        modalBlocker: Pair<Int, String>?,
        overlayBlockers: List<View>,
    ): RawNode {
        val id = ctx.registry.idFor(view)
        val className = view.javaClass.name
        val simpleName = resolveSimpleName(view.javaClass)

        val loc = IntArray(2)
        view.getLocationOnScreen(loc)
        val boundsRect = AndroidRect(loc[0], loc[1], loc[0] + view.width, loc[1] + view.height)
        val effectiveAlpha = accumulatedAlpha * view.alpha

        val scrollable = isScrollableView(view)
        val actions = collectActions(view, scrollable).toMutableList()

        // Extract semantic fields (NodeAdapter -> built-in descriptors -> accessibility fallback)
        var role: String? = null
        var text: String? = null
        var label: String? = null
        var hint: String? = null
        var value: String? = null
        var checkedOverride: Boolean? = null
        var origin = "view"
        var testId = resolveTestId(view)
        var ext: MutableMap<String, io.github.mimichunterz.mobileuse.protocol.JsonValue>? = null

        val matchedAdapter = findAdapter(view)
        if (matchedAdapter != null) {
            val builder = NodeMetadataBuilder()
            @Suppress("UNCHECKED_CAST")
            (matchedAdapter as NodeAdapter<Any>).describe(view, builder)
            role = builder.role
            text = builder.text
            label = builder.label
            hint = builder.hint
            value = builder.value
            builder.testId?.let { testId = it }
            if (builder.ext.isNotEmpty()) {
                ext = builder.ext
            }
            origin = "adapter:${matchedAdapter.javaClass.simpleName}"
        } else {
            if (view is TextView) {
                text = view.text?.toString()?.takeIf { it.isNotEmpty() }
                hint = view.hint?.toString()?.takeIf { it.isNotEmpty() }
            }
            label = view.contentDescription?.toString()?.takeIf { it.isNotEmpty() }

            val a11y = A11ySupport.readViewFallback(view)
            if (a11y != null) {
                if (text == null && a11y.text != null) text = a11y.text
                if (a11y.value != null) value = a11y.value
                if (label == null && a11y.label != null) label = a11y.label
                if (view !is CompoundButton && a11y.checked != null) checkedOverride = a11y.checked
                for (act in a11y.extraActions) {
                    if (act !in actions) actions.add(act)
                }
            }
        }

        // label carries only extra information: drop it when it merely repeats the visible text
        if (label != null && label == text) label = null
        val state = NodeState(
            enabled = view.isEnabled,
            checked = if (view is CompoundButton) view.isChecked else checkedOverride,
            selected = if (view.isSelected) true else null,
            focused = if (view.isFocused) true else null,
            scrollable = if (scrollable) true else null,
        )

        // Tri-state visibility: hidden -> offscreen -> blocked
        val visibility: NodeVisibility? = when {
            isHiddenView(view, effectiveAlpha) -> NodeVisibilityHidden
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
            actions.isNotEmpty() -> {
                inferSiblingBlocker(boundsRect, overlayBlockers, ctx)
            }
            else -> null
        }

        val childrenNodes = if (
            visibility !is NodeVisibilityHidden &&
            ctx.checkBudget()
        ) {
            val nextClip = if (view is ViewGroup) {
                if (view.clipChildren) intersectRect(clipRect, boundsRect) else clipRect
            } else {
                intersectRect(clipRect, boundsRect)
            }
            val nextScrollBounds = if (scrollable) boundsRect else scrollBounds
            val list = ArrayList<RawNode>()
            if (view is ViewGroup) {
                val childCount = view.childCount
                val allChildren = Array(childCount) { view.getChildAt(it) }
                val drawOrderPos = IntArray(childCount) { -1 }
                val blockingCandidates = ArrayList<Pair<Int, View>>()
                if (childCount > 1) {
                    val visibleIndices = ArrayList<Int>(childCount)
                    for (i in 0 until childCount) {
                        val c = allChildren[i]
                        if (c.visibility == View.VISIBLE && c.width > 0 && c.height > 0) {
                            visibleIndices.add(i)
                        }
                    }
                    if (visibleIndices.size > 1) {
                        val zValues = FloatArray(visibleIndices.size) { allChildren[visibleIndices[it]].z }
                        val sortedPositions = orderIndicesByDrawZ(zValues)
                        for (drawPos in sortedPositions.indices) {
                            val origIndex = visibleIndices[sortedPositions[drawPos]]
                            drawOrderPos[origIndex] = drawPos
                            val candidate = allChildren[origIndex]
                            if (isTouchBlockingCandidate(candidate)) {
                                blockingCandidates.add(drawPos to candidate)
                            }
                        }
                    }
                }

                for (i in 0 until childCount) {
                    if (!ctx.checkBudget()) break
                    val child = allChildren[i]
                    // Delegate to higher-priority NodeProvider (e.g. ComposeProvider) if claimed
                    val delegate = delegates.firstOrNull { it.claims(child) }
                    if (delegate != null) {
                        delegate.snapshot(child, ctx)?.let { list.add(it) }
                        continue
                    }
                    val childOverlays = if (blockingCandidates.isEmpty() || drawOrderPos[i] < 0) {
                        overlayBlockers
                    } else {
                        val myDrawPos = drawOrderPos[i]
                        val localAbove = blockingCandidates
                            .filter { (pos, _) -> pos > myDrawPos }
                            .map { (_, v) -> v }
                        when {
                            localAbove.isEmpty() -> overlayBlockers
                            overlayBlockers.isEmpty() -> localAbove
                            else -> localAbove + overlayBlockers
                        }
                    }
                    list.add(
                        snapshotView(
                            view = child,
                            ctx = ctx,
                            screenRect = screenRect,
                            clipRect = nextClip,
                            scrollBounds = nextScrollBounds,
                            accumulatedAlpha = effectiveAlpha,
                            modalBlocker = modalBlocker,
                            overlayBlockers = childOverlays,
                        ),
                    )
                }
            }
            if (matchedAdapter != null && ctx.checkBudget()) {
                @Suppress("UNCHECKED_CAST")
                val extraChildren = (matchedAdapter as NodeAdapter<Any>).children(view)
                for (extra in extraChildren) {
                    if (!ctx.checkBudget()) break
                    val delegate = delegates.firstOrNull { it.claims(extra) }
                    if (delegate != null) {
                        delegate.snapshot(extra, ctx)?.let { list.add(it) }
                        continue
                    }
                    if (extra is View) {
                        list.add(
                            snapshotView(
                                view = extra,
                                ctx = ctx,
                                screenRect = screenRect,
                                clipRect = nextClip,
                                scrollBounds = nextScrollBounds,
                                accumulatedAlpha = effectiveAlpha,
                                modalBlocker = modalBlocker,
                                overlayBlockers = overlayBlockers,
                            ),
                        )
                    } else {
                        list.add(snapshotVirtualNode(extra, boundsRect, visibility, ctx))
                    }
                }
            } else if (matchedAdapter == null && ctx.checkBudget()) {
                val a11yChildren = A11ySupport.snapshotVirtualChildren(
                    hostView = view,
                    screenRect = screenRect,
                    clipRect = nextClip,
                    scrollBounds = nextScrollBounds,
                    modalBlocker = modalBlocker,
                    ctx = ctx,
                )
                list.addAll(a11yChildren)
            }
            list.takeIf { it.isNotEmpty() }
        } else {
            null
        }

        return RawNode(
            id = id,
            className = className,
            simpleName = simpleName,
            role = role,
            text = text,
            label = label,
            hint = hint,
            value = value,
            testId = testId,
            bounds = Rect(
                x = boundsRect.left.toDouble(),
                y = boundsRect.top.toDouble(),
                width = boundsRect.width().toDouble(),
                height = boundsRect.height().toDouble(),
            ),
            state = state,
            visibility = visibility,
            actions = actions,
            origin = origin,
            ext = ext,
            children = childrenNodes,
        )
    }

    private fun isHiddenView(view: View, effectiveAlpha: Float): Boolean {
        return view.visibility != View.VISIBLE ||
            effectiveAlpha < 0.01f ||
            view.width <= 0 ||
            view.height <= 0
    }

    private fun computeOffscreenDirection(bounds: AndroidRect, refRect: AndroidRect): OffscreenDirection? {
        return computeOffscreenDirection(
            left = bounds.left,
            top = bounds.top,
            right = bounds.right,
            bottom = bounds.bottom,
            refLeft = refRect.left,
            refTop = refRect.top,
            refRight = refRect.right,
            refBottom = refRect.bottom,
        )
    }

    private fun intersectRect(a: AndroidRect, b: AndroidRect): AndroidRect {
        val intersected = AndroidRect(a)
        return if (intersected.intersect(b)) intersected else AndroidRect(0, 0, 0, 0)
    }

    private fun isTouchBlockingCandidate(view: View): Boolean {
        return view.visibility == View.VISIBLE &&
            view.width > 0 &&
            view.height > 0 &&
            (view.isClickable || view.isLongClickable || view.isFocusable)
    }

    private fun collectBlockersAboveChild(parent: ViewGroup, targetChild: View): List<View> {
        val childCount = parent.childCount
        if (childCount <= 1) return emptyList()
        val visibleIndices = ArrayList<Int>(childCount)
        var targetVisibleIdx = -1
        for (i in 0 until childCount) {
            val c = parent.getChildAt(i)
            if (c === targetChild) {
                targetVisibleIdx = visibleIndices.size
                visibleIndices.add(i)
            } else if (c.visibility == View.VISIBLE && c.width > 0 && c.height > 0) {
                visibleIndices.add(i)
            }
        }
        if (targetVisibleIdx < 0 || visibleIndices.size <= 1) return emptyList()
        val zValues = FloatArray(visibleIndices.size) { parent.getChildAt(visibleIndices[it]).z }
        val sortedPositions = orderIndicesByDrawZ(zValues)
        val targetDrawPos = sortedPositions.indexOf(targetVisibleIdx)
        if (targetDrawPos < 0 || targetDrawPos == sortedPositions.lastIndex) return emptyList()
        val result = ArrayList<View>()
        for (pos in (targetDrawPos + 1) until sortedPositions.size) {
            val sib = parent.getChildAt(visibleIndices[sortedPositions[pos]])
            if (isTouchBlockingCandidate(sib)) {
                result.add(sib)
            }
        }
        return result
    }

    private fun inferSiblingBlocker(
        targetBounds: AndroidRect,
        overlayBlockers: List<View>,
        ctx: SnapshotContext,
    ): NodeVisibilityBlocked? {
        if (overlayBlockers.isEmpty()) return null
        val cx = targetBounds.centerX()
        val cy = targetBounds.centerY()
        val loc = IntArray(2)
        for (i in overlayBlockers.lastIndex downTo 0) {
            val blocker = overlayBlockers[i]
            if (!isTouchBlockingCandidate(blocker)) continue
            blocker.getLocationOnScreen(loc)
            val blockerRect = AndroidRect(loc[0], loc[1], loc[0] + blocker.width, loc[1] + blocker.height)
            if (blockerRect.contains(cx, cy)) {
                val byId = ctx.registry.idFor(blocker)
                return NodeVisibilityBlocked(
                    byId = byId,
                    byName = resolveSimpleName(blocker.javaClass),
                    inferred = true,
                )
            }
        }
        return null
    }

    private fun collectActions(view: View, scrollable: Boolean): List<NodeActionKind> {
        val actions = ArrayList<NodeActionKind>(3)
        if (view.isClickable || view is CompoundButton) {
            actions.add(NodeActionKind.CLICK)
        }
        if (view.isLongClickable) {
            actions.add(NodeActionKind.LONG_CLICK)
        }
        if (view is EditText) {
            actions.add(NodeActionKind.SET_TEXT)
        }
        if (scrollable) {
            actions.add(NodeActionKind.SCROLL)
        }
        return actions
    }

    private fun isScrollableView(view: View): Boolean {
        if (view is ScrollView || view is HorizontalScrollView || view is AbsListView) {
            return true
        }
        val name = view.javaClass.name
        if (name.contains("RecyclerView") || name.contains("NestedScrollView") || name.contains("ViewPager")) {
            return true
        }
        return view.canScrollVertically(1) ||
            view.canScrollVertically(-1) ||
            view.canScrollHorizontally(1) ||
            view.canScrollHorizontally(-1)
    }

    private fun snapshotVirtualNode(
        target: Any,
        parentBounds: AndroidRect,
        parentVisibility: NodeVisibility?,
        ctx: SnapshotContext,
    ): RawNode {
        val id = ctx.registry.idFor(target)
        val className = target.javaClass.name
        val simpleName = resolveSimpleName(target.javaClass)

        var role: String? = null
        var text: String? = null
        var label: String? = null
        var hint: String? = null
        var value: String? = null
        var testId: String? = null
        var origin = "adapter"
        var ext: MutableMap<String, io.github.mimichunterz.mobileuse.protocol.JsonValue>? = null

        val matchedAdapter = findAdapter(target)
        if (matchedAdapter != null) {
            val builder = NodeMetadataBuilder()
            @Suppress("UNCHECKED_CAST")
            (matchedAdapter as NodeAdapter<Any>).describe(target, builder)
            role = builder.role
            text = builder.text
            label = builder.label
            hint = builder.hint
            value = builder.value
            testId = builder.testId
            if (builder.ext.isNotEmpty()) {
                ext = builder.ext
            }
            origin = "adapter:${matchedAdapter.javaClass.simpleName}"
        }
        if (label != null && label == text) label = null

        val childrenNodes = if (matchedAdapter != null && ctx.checkBudget()) {
            @Suppress("UNCHECKED_CAST")
            val nested = (matchedAdapter as NodeAdapter<Any>).children(target)
            if (nested.isEmpty()) {
                null
            } else {
                val list = ArrayList<RawNode>(nested.size)
                for (child in nested) {
                    if (!ctx.checkBudget()) break
                    list.add(snapshotVirtualNode(child, parentBounds, parentVisibility, ctx))
                }
                list.takeIf { it.isNotEmpty() }
            }
        } else {
            null
        }

        return RawNode(
            id = id,
            className = className,
            simpleName = simpleName,
            role = role,
            text = text,
            label = label,
            hint = hint,
            value = value,
            testId = testId,
            bounds = Rect(
                x = parentBounds.left.toDouble(),
                y = parentBounds.top.toDouble(),
                width = parentBounds.width().toDouble(),
                height = parentBounds.height().toDouble(),
            ),
            state = NodeState(enabled = true),
            visibility = parentVisibility,
            actions = emptyList(),
            origin = origin,
            ext = ext,
            children = childrenNodes,
        )
    }

    /**
     * Resolves the most specific adapter for [target]: walks the concrete superclass chain first,
     * then falls back to interface matches. Unregistered subclasses automatically inherit their
     * nearest registered superclass adapter.
     */
    private fun findAdapter(target: Any): NodeAdapter<*>? {
        if (adapters.isEmpty()) return null
        var current: Class<*>? = target.javaClass
        while (current != null) {
            adapters.firstOrNull { it.targetType == current }?.let { return it }
            current = current.superclass
        }
        return adapters.firstOrNull { it.targetType.isInstance(target) }
    }

    private fun resolveTestId(view: View): String? {
        val resId = view.id
        if (resId == View.NO_ID || resId == 0) return null
        return try {
            view.resources.getResourceEntryName(resId)
        } catch (_: Throwable) {
            null
        }
    }

    private fun computeScreenRect(view: View): AndroidRect {
        val screen = ScreenHelper.currentScreen(view.context)
        return AndroidRect(0, 0, screen.width, screen.height)
    }

    companion object {
        fun resolveSimpleName(clazz: Class<*>): String {
            var current: Class<*>? = clazz
            while (current != null) {
                val simple = current.simpleName
                if (simple.isNotEmpty()) return simple
                current = current.superclass
            }
            return clazz.name.substringAfterLast('.')
        }

        /**
         * Sorts indices `0 until zValues.size` into Android draw order: ascending `z`,
         * breaking ties by ascending original child index.
         */
        internal fun orderIndicesByDrawZ(zValues: FloatArray): IntArray {
            val indices = Array(zValues.size) { it }
            indices.sortWith(compareBy<Int>({ zValues[it] }, { it }))
            return IntArray(indices.size) { indices[it] }
        }

        internal fun computeOffscreenDirection(
            left: Int,
            top: Int,
            right: Int,
            bottom: Int,
            refLeft: Int,
            refTop: Int,
            refRight: Int,
            refBottom: Int,
        ): OffscreenDirection? {
            return when {
                bottom <= refTop -> OffscreenDirection.ABOVE
                top >= refBottom -> OffscreenDirection.BELOW
                right <= refLeft -> OffscreenDirection.LEFT
                left >= refRight -> OffscreenDirection.RIGHT
                else -> null
            }
        }
    }
}
