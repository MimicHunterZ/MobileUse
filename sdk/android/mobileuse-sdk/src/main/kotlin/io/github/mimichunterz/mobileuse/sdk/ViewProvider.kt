package io.github.mimichunterz.mobileuse.sdk

import android.view.View
import android.view.ViewGroup
import android.widget.AbsListView
import android.widget.CompoundButton
import android.widget.EditText
import android.widget.HorizontalScrollView
import android.widget.ScrollView
import android.widget.TextView
import io.github.mimichunterz.mobileuse.core.MountedView
import io.github.mimichunterz.mobileuse.core.NodeAdapter
import io.github.mimichunterz.mobileuse.core.NodeHandle
import io.github.mimichunterz.mobileuse.core.NodeMetadataBuilder
import io.github.mimichunterz.mobileuse.core.NodeProvider
import io.github.mimichunterz.mobileuse.core.OverlayBlocker
import io.github.mimichunterz.mobileuse.core.RectPx
import io.github.mimichunterz.mobileuse.core.SnapshotContext
import io.github.mimichunterz.mobileuse.core.TraversalContext
import io.github.mimichunterz.mobileuse.core.ViewGeometry
import io.github.mimichunterz.mobileuse.protocol.NodeActionKind
import io.github.mimichunterz.mobileuse.protocol.NodeState
import io.github.mimichunterz.mobileuse.protocol.NodeVisibility
import io.github.mimichunterz.mobileuse.protocol.NodeVisibilityHidden
import io.github.mimichunterz.mobileuse.protocol.RawNode
import java.lang.ref.WeakReference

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

    override fun snapshot(mount: Any, ctx: SnapshotContext, traversal: TraversalContext): RawNode? {
        val view = mount as? View ?: return null
        return snapshotView(view, ctx, traversal, ViewGeometry.at(view))
    }

    fun dispatch(
        target: Any,
        ctx: SnapshotContext,
        traversal: TraversalContext,
        parent: View?,
        geometry: ViewGeometry?,
        parentVisibility: NodeVisibility?,
    ): RawNode? {
        if (!ctx.isActive()) return null
        if (target is MountedView) return snapshotView(target.view, ctx, traversal, target.geometry)
        val delegate = delegates.firstOrNull { it.claims(target) }
        if (delegate != null) return delegate.snapshot(target, ctx, traversal)
        if (target !is View) {
            return snapshotVirtualNode(target, requireNotNull(parent), requireNotNull(geometry).bounds, parentVisibility, ctx, traversal)
        }
        if (parent == null || geometry == null || target.parent !== parent) return snapshot(target, ctx, traversal)
        return snapshotView(target, ctx, traversal, geometry.child(parent, target))
    }

    private fun snapshotView(
        view: View,
        ctx: SnapshotContext,
        traversal: TraversalContext,
        geometry: ViewGeometry,
    ): RawNode {
        val id = ctx.registry.idFor(view)
        val className = view.javaClass.name
        val simpleName = resolveSimpleName(view.javaClass)

        val boundsRect = geometry.bounds
        val effectiveAlpha = if (view.visibility == View.VISIBLE) traversal.accumulatedAlpha * view.alpha else 0f

        val scrollable = isScrollableView(view)
        val actions = collectActions(view, scrollable).toMutableList()

        // Extract semantic fields (NodeAdapter -> built-in descriptors -> accessibility fallback)
        var role: String? = null
        var text: String? = null
        var label: String? = null
        var hint: String? = null
        var value: String? = null
        var checkedOverride: Boolean? = null
        var source: String? = null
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
            source = "adapter:${matchedAdapter.javaClass.simpleName}"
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

        val current = traversal.copy(accumulatedAlpha = effectiveAlpha)
        val visibility = current.visibility(boundsRect, actions.isNotEmpty(), ctx.registry)
        val childrenNodes = ArrayList<RawNode>()
        if (visibility !is NodeVisibilityHidden && ctx.isActive()) {
            val clip = if (view is ViewGroup && !view.clipChildren) current.clipRect else current.clipRect.intersect(boundsRect)
            val next = current.copy(
                clipRect = clip,
                scrollBounds = if (scrollable) boundsRect else current.scrollBounds,
                snapshotChild = { target, childTraversal ->
                    dispatch(target, ctx, childTraversal, view, geometry, visibility)
                },
            )
            if (view is ViewGroup) {
                val children = Array(view.childCount) { view.getChildAt(it) }
                val drawOrder = orderIndicesByDrawZ(FloatArray(children.size) { children[it].z })
                val positions = IntArray(children.size)
                val blockers = ArrayList<Pair<Int, OverlayBlocker>>()
                for (pos in drawOrder.indices.reversed()) {
                    if (!ctx.isActive()) break
                    val index = drawOrder[pos]
                    positions[index] = pos
                    val child = children[index]
                    if (pos == 0 || !isTouchBlockingCandidate(child)) continue
                    val rect = geometry.child(view, child).bounds.intersect(clip)
                    if (!rect.empty) blockers.add(pos to OverlayBlocker(rect, resolveSimpleName(child.javaClass)) { it.idFor(child) })
                }
                for ((index, child) in children.withIndex()) {
                    if (!ctx.isActive()) break
                    val above = blockers.takeWhile { it.first > positions[index] }.map { it.second }
                    val childCtx = if (above.isEmpty()) next else next.copy(overlayBlockers = next.overlayBlockers + above)
                    next.snapshotChild(child, childCtx)?.let(childrenNodes::add)
                }
            }
            if (matchedAdapter != null) {
                @Suppress("UNCHECKED_CAST")
                for (child in (matchedAdapter as NodeAdapter<Any>).children(view)) {
                    if (!ctx.isActive()) break
                    if (child is View && child.parent === view) continue
                    next.snapshotChild(child, next)?.let(childrenNodes::add)
                }
            } else if (ctx.isActive()) {
                childrenNodes.addAll(A11ySupport.snapshotVirtualChildren(view, next, ctx))
            }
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
            bounds = boundsRect.toRect(),
            state = state,
            visibility = visibility,
            actions = actions,
            origin = "view",
            source = source,
            ext = ext,
            children = childrenNodes.takeIf { it.isNotEmpty() },
        )
    }

    private fun isTouchBlockingCandidate(view: View): Boolean {
        return view.visibility == View.VISIBLE &&
            view.width > 0 &&
            view.height > 0 &&
            (view.isClickable || view.isLongClickable || TouchListenerLookup.hasListener(view))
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
        host: View,
        parentBounds: RectPx,
        parentVisibility: NodeVisibility?,
        ctx: SnapshotContext,
        traversal: TraversalContext,
    ): RawNode {
        val id = ctx.registry.idForAdapterChild(host, target) {
            AdapterVirtualNodeHandle(host, target)
        }
        val className = target.javaClass.name
        val simpleName = resolveSimpleName(target.javaClass)

        var role: String? = null
        var text: String? = null
        var label: String? = null
        var hint: String? = null
        var value: String? = null
        var testId: String? = null
        var source: String? = null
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
            source = "adapter:${matchedAdapter.javaClass.simpleName}"
        }
        if (label != null && label == text) label = null

        val childrenNodes = if (matchedAdapter != null && ctx.isActive()) {
            @Suppress("UNCHECKED_CAST")
            val nested = (matchedAdapter as NodeAdapter<Any>).children(target)
            if (nested.isEmpty()) {
                null
            } else {
                val list = ArrayList<RawNode>(nested.size)
                for (child in nested) {
                    if (!ctx.isActive()) break
                    traversal.snapshotChild(child, traversal)?.let(list::add)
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
            bounds = parentBounds.toRect(),
            state = NodeState(enabled = true),
            visibility = parentVisibility,
            actions = emptyList(),
            origin = "view",
            source = source,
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
    }
}

private class AdapterVirtualNodeHandle(host: View, child: Any) : NodeHandle {
    private val hostRef = WeakReference(host)
    private val childRef = WeakReference(child)
    override val target: Any? get() = childRef.get()
    override fun isAlive() = hostRef.get()?.isAttachedToWindow == true && target != null
}

private object TouchListenerLookup {
    private val fields by lazy {
        runCatching {
            val info = View::class.java.getDeclaredField("mListenerInfo").apply { isAccessible = true }
            val listener = info.type.getDeclaredField("mOnTouchListener").apply { isAccessible = true }
            info to listener
        }.getOrNull()
    }

    fun hasListener(view: View): Boolean {
        val (info, listener) = fields ?: return false
        return runCatching { info.get(view)?.let { listener.get(it) } != null }.getOrDefault(false)
    }
}
