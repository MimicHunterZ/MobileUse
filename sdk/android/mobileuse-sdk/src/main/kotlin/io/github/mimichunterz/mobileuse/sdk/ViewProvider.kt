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
            clipRect = screenRect,
            scrollBounds = null,
            accumulatedAlpha = 1.0f,
            modalBlocker = null,
            higherSiblings = emptyList(),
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
            clipRect = screenRect,
            scrollBounds = null,
            accumulatedAlpha = 1.0f,
            modalBlocker = modalBlocker,
            higherSiblings = emptyList(),
        )
    }

    override fun resolve(localKey: String): NodeHandle? = null

    private fun snapshotView(
        view: View,
        ctx: SnapshotContext,
        clipRect: AndroidRect,
        scrollBounds: AndroidRect?,
        accumulatedAlpha: Float,
        modalBlocker: Pair<Int, String>?,
        higherSiblings: List<View>,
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
                if (value == null && a11y.value != null) value = a11y.value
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
                val refRect = scrollBounds ?: clipRect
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
                inferSiblingBlocker(view, boundsRect, higherSiblings, ctx)
            }
            else -> null
        }

        val childrenNodes = if (
            visibility !is NodeVisibilityHidden &&
            ctx.checkBudget()
        ) {
            val list = ArrayList<RawNode>()
            if (view is ViewGroup) {
                val nextClip = if (view.clipChildren) {
                    val intersected = AndroidRect(clipRect)
                    if (!intersected.intersect(boundsRect)) {
                        AndroidRect(0, 0, 0, 0)
                    } else {
                        intersected
                    }
                } else {
                    clipRect
                }
                val nextScrollBounds = if (scrollable) boundsRect else scrollBounds
                val childCount = view.childCount
                val allChildren = (0 until childCount).map { view.getChildAt(it) }

                for (i in 0 until childCount) {
                    if (!ctx.checkBudget()) break
                    val child = allChildren[i]
                    // Delegate to higher-priority NodeProvider (e.g. ComposeProvider) if claimed
                    val delegate = delegates.firstOrNull { it.claims(child) }
                    if (delegate != null) {
                        delegate.snapshot(child, ctx)?.let { list.add(it) }
                        continue
                    }
                    val siblingsAbove = if (i + 1 < childCount) allChildren.subList(i + 1, childCount) else emptyList()
                    list.add(
                        snapshotView(
                            view = child,
                            ctx = ctx,
                            clipRect = nextClip,
                            scrollBounds = nextScrollBounds,
                            accumulatedAlpha = effectiveAlpha,
                            modalBlocker = null,
                            higherSiblings = siblingsAbove,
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
                                clipRect = clipRect,
                                scrollBounds = scrollBounds,
                                accumulatedAlpha = effectiveAlpha,
                                modalBlocker = modalBlocker,
                                higherSiblings = emptyList(),
                            ),
                        )
                    } else {
                        list.add(snapshotVirtualNode(extra, boundsRect, visibility, ctx))
                    }
                }
            } else if (matchedAdapter == null && ctx.checkBudget()) {
                val a11yChildren = A11ySupport.snapshotVirtualChildren(
                    hostView = view,
                    clipRect = clipRect,
                    scrollBounds = scrollBounds,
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
        return when {
            bounds.bottom <= refRect.top -> OffscreenDirection.ABOVE
            bounds.top >= refRect.bottom -> OffscreenDirection.BELOW
            bounds.right <= refRect.left -> OffscreenDirection.LEFT
            bounds.left >= refRect.right -> OffscreenDirection.RIGHT
            else -> null
        }
    }

    private fun inferSiblingBlocker(
        target: View,
        targetBounds: AndroidRect,
        higherSiblings: List<View>,
        ctx: SnapshotContext,
    ): NodeVisibilityBlocked? {
        if (higherSiblings.isEmpty()) return null
        val cx = targetBounds.centerX()
        val cy = targetBounds.centerY()
        val loc = IntArray(2)
        for (i in higherSiblings.lastIndex downTo 0) {
            val sib = higherSiblings[i]
            if (sib.visibility != View.VISIBLE || sib.width <= 0 || sib.height <= 0) continue
            if (sib.z < target.z) continue
            val consumesTouch = sib.isClickable || sib.isLongClickable || sib.isFocusable
            if (!consumesTouch) continue
            sib.getLocationOnScreen(loc)
            val sibRect = AndroidRect(loc[0], loc[1], loc[0] + sib.width, loc[1] + sib.height)
            if (sibRect.contains(cx, cy)) {
                val byId = ctx.registry.idFor(sib)
                return NodeVisibilityBlocked(
                    byId = byId,
                    byName = resolveSimpleName(sib.javaClass),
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
        val dm = view.resources.displayMetrics
        return AndroidRect(0, 0, dm.widthPixels, dm.heightPixels)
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
    }
}
