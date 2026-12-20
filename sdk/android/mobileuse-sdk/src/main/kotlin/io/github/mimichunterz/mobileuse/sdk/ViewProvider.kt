package io.github.mimichunterz.mobileuse.sdk

import android.graphics.RectF
import android.view.Display
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import io.github.mimichunterz.mobileuse.core.MobileUseException
import io.github.mimichunterz.mobileuse.core.MountedView
import io.github.mimichunterz.mobileuse.core.NodeAdapter
import io.github.mimichunterz.mobileuse.core.NodeMetadataBuilder
import io.github.mimichunterz.mobileuse.core.NodeProvider
import io.github.mimichunterz.mobileuse.core.OverlayBlocker
import io.github.mimichunterz.mobileuse.core.PerfKeys
import io.github.mimichunterz.mobileuse.core.RectPx
import io.github.mimichunterz.mobileuse.core.SnapshotContext
import io.github.mimichunterz.mobileuse.core.TraversalContext
import io.github.mimichunterz.mobileuse.core.ViewGeometry
import io.github.mimichunterz.mobileuse.core.WeakEvalHandle
import io.github.mimichunterz.mobileuse.core.ensureRequestActive
import io.github.mimichunterz.mobileuse.core.withOwner
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.NodeState
import io.github.mimichunterz.mobileuse.protocol.NodeVisibility
import io.github.mimichunterz.mobileuse.protocol.NodeVisibilityHidden
import io.github.mimichunterz.mobileuse.protocol.RawNode
import io.github.mimichunterz.mobileuse.protocol.TouchGeometry
import io.github.mimichunterz.mobileuse.protocol.TouchWindow
import java.lang.ref.WeakReference
import java.util.IdentityHashMap
import java.util.concurrent.ConcurrentHashMap

/**
 * @param delegates providers for other UI frameworks embedded in the View tree, highest priority first.
 */
internal class ViewProvider(
    private val delegates: List<NodeProvider>,
    private val adapters: List<NodeAdapter<*>>,
) : NodeProvider {
    private val customTouch = ConcurrentHashMap<Class<*>, Boolean>()

    override val id: String = "view"
    override val priority: Int = 0

    override fun claims(host: Any): Boolean = host is View

    fun checkAdapterMembership(handle: WeakEvalHandle, callerActive: () -> Boolean) {
        if (handle !is AdapterVirtualNodeHandle) return
        fun detached(): Nothing = throw MobileUseException(ErrorCode.NOT_HITTABLE, "Node is detached")
        checkAdapterChild(handle.host ?: detached(), handle.target ?: detached(), callerActive)
    }

    fun checkAdapterChild(host: Any, target: Any, callerActive: () -> Boolean) {
        val path = ArrayDeque<Any>()
        val children = IdentityHashMap<Any, Iterator<Any>>()
        fun enter(parent: Any) {
            if (children.containsKey(parent)) return
            @Suppress("UNCHECKED_CAST")
            val adapter = findAdapter(parent) as? NodeAdapter<Any> ?: return
            path.addLast(parent)
            children[parent] = adapter.children(parent).iterator()
        }
        enter(host)
        var found = false
        while (path.isNotEmpty()) {
            ensureRequestActive(callerActive)
            val iterator = children.getValue(path.last())
            if (!iterator.hasNext()) {
                children.remove(path.removeLast())
                continue
            }
            val child = iterator.next()
            if (child is View || child is MountedView || delegates.any { it.claims(child) }) continue
            if (child !== target) {
                enter(child)
                continue
            }
            if (found) throw MobileUseException(ErrorCode.AMBIGUOUS, "Multiple adapter children match the target")
            found = true
        }
        if (!found) throw MobileUseException(ErrorCode.NOT_HITTABLE, "Adapter child is detached")
    }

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
        val trace = ctx.trace
        if (target is MountedView) {
            return trace.withOwner(PerfKeys.OWNER_VIEW) {
                snapshotView(target.view, ctx, traversal, target.geometry)
            }
        }
        val delegate = delegates.firstOrNull { it.claims(target) }
        if (delegate != null) {
            return trace.withOwner(PerfKeys.providerOwner(delegate.id)) {
                delegate.snapshot(target, ctx, traversal)
            }
        }
        return trace.withOwner(PerfKeys.OWNER_VIEW) {
            dispatchNative(target, ctx, traversal, parent, geometry, parentVisibility)
        }
    }

    private fun dispatchNative(
        target: Any,
        ctx: SnapshotContext,
        traversal: TraversalContext,
        parent: View?,
        geometry: ViewGeometry?,
        parentVisibility: NodeVisibility?,
    ): RawNode? {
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

        val fields = A11ySupport.readView(view, ctx)
        val scrollable = fields.state.scrollable == true

        // Extract semantic fields (NodeAdapter -> built-in descriptors -> accessibility fallback)
        var role: String? = null
        var text: String? = null
        var label: String? = null
        var hint: String? = null
        var value: String? = null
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

            if (text == null) text = fields.text
            if (hint == null) hint = fields.hint
            value = fields.value
            if (label == null) label = fields.label
        }

        if (label == text) label = null
        val clipRect = view.clipBounds?.let { traversal.clipRect.intersect(geometry.map(RectF(it))) } ?: traversal.clipRect
        val current = traversal.copy(clipRect = clipRect, accumulatedAlpha = effectiveAlpha)
        val intercepts = isTouchBlockingCandidate(view)
        val checkOverlay = fields.actions.isNotEmpty() || intercepts || (view is TextView && !text.isNullOrEmpty())
        val visibility = current.visibility(boundsRect, checkOverlay, ctx.registry)
        val childrenNodes = ArrayList<RawNode>()
        val above = mutableListOf<OverlayBlocker>()
        if (visibility !is NodeVisibilityHidden && ctx.isActive()) {
            val overflow = view is ViewGroup && !view.clipChildren
            var clip = if (overflow) current.clipRect else current.clipRect.intersect(boundsRect)
            if (view is ViewGroup && view.clipToPadding &&
                (view.paddingLeft or view.paddingTop or view.paddingRight or view.paddingBottom) != 0
            ) {
                val padding = RectF(
                    view.paddingLeft.toFloat(), view.paddingTop.toFloat(),
                    (view.width - view.paddingRight).toFloat(), (view.height - view.paddingBottom).toFloat(),
                )
                clip = clip.intersect(geometry.map(padding))
            }
            val next = current.copy(
                clipRect = clip,
                touchClip = if (overflow) current.touchBounds(boundsRect) else current.touchClip,
                scrollBounds = if (scrollable) boundsRect else current.scrollBounds,
                snapshotChild = { target, childTraversal ->
                    dispatch(target, ctx, childTraversal, view, geometry, visibility)
                },
            )
            if (view is ViewGroup) {
                val children = Array(view.childCount) { view.getChildAt(it) }
                val drawOrder = view.touchOrder()
                val nodes = arrayOfNulls<RawNode>(children.size)
                for (pos in drawOrder.indices.reversed()) {
                    if (!ctx.isActive()) break
                    val index = drawOrder[pos]
                    nodes[index] = next.snapshotChild(children[index], next.forChild(above))
                }
                nodes.filterNotNullTo(childrenNodes)
            }
            if (matchedAdapter != null) {
                for (child in matchedAdapter.children(view)) {
                    if (!ctx.isActive()) break
                    if (child is View && child.parent === view) continue
                    next.snapshotChild(child, next)?.let(childrenNodes::add)
                }
            } else if (ctx.isActive()) {
                childrenNodes.addAll(A11ySupport.snapshotVirtualChildren(view, fields.childIds, next, ctx))
            }
        }

        val touch = current.touchBounds(boundsRect.intersect(current.clipRect))
        val isWindow = view.parent !is View && view.rootView === view
        val path = geometry.hitPath(view, touch)
        if (path != null) {
            if (ext == null) ext = mutableMapOf()
            ext["hitPath"] = path.toJson()
        }
        val clipped = if (path == null) current.rectangularClip(boundsRect, touch) else null
        val clipsChildren = path != null && view is ViewGroup
        val blockers = current.blockerIds(touch, if (intercepts) above else emptyList(), ctx.registry)
        if (clipped != null || blockers != null || clipsChildren) {
            if (ext == null) ext = mutableMapOf()
            ext["touch"] = TouchGeometry(
                clip = clipped,
                blockerIds = blockers,
                clipsChildren = true.takeIf { clipsChildren },
            ).toJson()
        }
        if (isWindow) {
            if (ext == null) ext = mutableMapOf()
            ext["window"] = TouchWindow(
                displayId = view.display?.displayId ?: Display.DEFAULT_DISPLAY,
                touchable = WindowRoots.touchable(view),
            ).toJson()
        }
        traversal.publishBlockers(touch, simpleName, id, intercepts, above)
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
            state = fields.state,
            visibility = visibility,
            actions = fields.actions,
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
            (view.isClickable || view.isLongClickable || view.isContextClickable ||
                TouchListenerLookup.hasListener(view) || customTouch.getOrPut(view.javaClass) {
                    listOf("dispatchTouchEvent", "onTouchEvent").any {
                        view.javaClass.getMethod(it, MotionEvent::class.java).declaringClass.classLoader !== View::class.java.classLoader
                    }
                })
    }

    private fun snapshotVirtualNode(
        target: Any,
        host: View,
        parentBounds: RectPx,
        parentVisibility: NodeVisibility?,
        ctx: SnapshotContext,
        traversal: TraversalContext,
    ): RawNode {
        val id = ctx.registry.idForVirtualObject("adapter", host, target, localKey = null, isRoot = false) {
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
            val nested = matchedAdapter.children(target)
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

private class AdapterVirtualNodeHandle(host: View, child: Any) : WeakEvalHandle {
    private val hostRef = WeakReference(host)
    val host: View? get() = hostRef.get()
    private val childRef = WeakReference(child)
    override val target: Any? get() = childRef.get()
    override val evalTarget: Any? get() = childRef.get()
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

private object ChildOrder {
    val enabled by lazy {
        ViewGroup::class.java.getDeclaredMethod("isChildrenDrawingOrderEnabled").apply { isAccessible = true }
    }
    val index by lazy {
        ViewGroup::class.java.getDeclaredMethod(
            "getChildDrawingOrder", Int::class.javaPrimitiveType, Int::class.javaPrimitiveType,
        ).apply { isAccessible = true }
    }
}

private fun ViewGroup.touchOrder(): IntArray {
    if (childCount > 1) {
        try {
            if (ChildOrder.enabled.invoke(this) == true) {
                return (0 until childCount).map { ChildOrder.index.invoke(this, childCount, it) as Int }
                    .sortedBy { getChildAt(it).z }.toIntArray()
            }
        } catch (_: ReflectiveOperationException) {
            // 绘制顺序只影响遮挡偏好，不阻断点击。
        }
    }
    return ViewProvider.orderIndicesByDrawZ(FloatArray(childCount) { getChildAt(it).z })
}
