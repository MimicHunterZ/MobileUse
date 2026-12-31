package io.github.mimichunterz.mobileuse.sdk

import android.graphics.RectF
import android.view.Display
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import io.github.mimichunterz.mobileuse.core.MobileUseException
import io.github.mimichunterz.mobileuse.core.MountedView
import io.github.mimichunterz.mobileuse.core.NodeAdapterRunner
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
    private val adapters: NodeAdapterRunner,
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
            if (adapters.find(parent) == null) return
            path.add(parent)
            children[parent] = adapters.children(parent).iterator()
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
        val delegate = if (target is MountedView) null else delegates.firstOrNull { it.claims(target) }
        if (delegate != null) {
            return trace.withOwner(PerfKeys.providerOwner(delegate.id)) {
                delegate.snapshot(target, ctx, traversal)
            }
        }
        return trace.withOwner(PerfKeys.OWNER_VIEW) {
            when {
                target is MountedView -> snapshotView(target.view, ctx, traversal, target.geometry)
                target !is View -> snapshotVirtualNode(
                    target, requireNotNull(parent), requireNotNull(geometry).bounds, parentVisibility, ctx, traversal,
                )
                parent != null && geometry != null && target.parent === parent ->
                    snapshotView(target, ctx, traversal, geometry.child(parent, target))
                else -> snapshot(target, ctx, traversal)
            }
        }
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

        val testId = resolveTestId(view)
        val resolved = ctx.adapters.describe(view)
        val text: String?
        val label: String?
        val hint: String?
        val value: String?
        if (resolved != null) {
            text = resolved.text
            label = resolved.label
            hint = resolved.hint
            value = resolved.value
        } else {
            val textView = view as? TextView
            text = textView?.text?.toString()?.ifEmpty { null } ?: fields.text
            hint = textView?.hint?.toString()?.ifEmpty { null } ?: fields.hint
            val description = view.contentDescription?.toString()?.ifEmpty { null } ?: fields.label
            label = description?.takeUnless { it == text }
            value = fields.value
        }
        val clipRect = view.clipBounds?.let { traversal.clipRect.intersect(geometry.map(RectF(it))) } ?: traversal.clipRect
        val current = traversal.copy(clipRect = clipRect, accumulatedAlpha = effectiveAlpha)
        val intercepts = isTouchBlockingCandidate(view)
        val checkOverlay = fields.actions.isNotEmpty() || intercepts || (view is TextView && !text.isNullOrEmpty())
        val visibility = current.visibility(boundsRect, checkOverlay, ctx.registry)
        var childrenNodes: List<RawNode>? = null
        var above: List<OverlayBlocker> = emptyList()
        val hasChildren = view is ViewGroup || resolved != null || fields.childIds.isNotEmpty()
        if (visibility !is NodeVisibilityHidden && ctx.isActive() && hasChildren) {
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
            val result = ArrayList<RawNode>()
            if (view is ViewGroup && view.childCount > 0) {
                val blockers = mutableListOf<OverlayBlocker>()
                above = blockers
                val children = Array(view.childCount) { view.getChildAt(it) }
                val drawOrder = view.touchOrder()
                val nodes = arrayOfNulls<RawNode>(children.size)
                for (pos in drawOrder.indices.reversed()) {
                    if (!ctx.isActive()) break
                    val index = drawOrder[pos]
                    nodes[index] = next.snapshotChild(children[index], next.forChild(blockers))
                }
                nodes.filterNotNullTo(result)
            }
            if (resolved != null) {
                appendAdapterChildren(view, ctx, next, result)
            } else if (ctx.isActive()) {
                result.addAll(A11ySupport.snapshotVirtualChildren(view, fields.childIds, next, ctx))
            }
            childrenNodes = result.takeIf { it.isNotEmpty() }
        }

        val touch = current.touchBounds(boundsRect.intersect(current.clipRect))
        val isWindow = view.parent !is View && view.rootView === view
        val path = geometry.hitPath(view, touch)
        val clipped = if (path == null) current.rectangularClip(boundsRect, touch) else null
        val clipsChildren = path != null && view is ViewGroup
        val blockers = current.blockerIds(touch, if (intercepts) above else emptyList(), ctx.registry)
        val geometryInfo = if (clipped != null || blockers != null || clipsChildren) {
            TouchGeometry(clip = clipped, blockerIds = blockers, clipsChildren = true.takeIf { clipsChildren })
        } else null
        val window = if (isWindow) {
            TouchWindow(
                displayId = view.display?.displayId ?: Display.DEFAULT_DISPLAY,
                touchable = WindowRoots.touchable(view),
            )
        } else null
        traversal.publishBlockers(touch, simpleName, id, intercepts, above)
        return RawNode(
            id = id,
            className = className,
            simpleName = simpleName,
            role = resolved?.role,
            text = text,
            label = label,
            hint = hint,
            value = value,
            testId = resolved?.testId ?: testId,
            bounds = boundsRect.toRect(),
            state = fields.state,
            visibility = visibility,
            actions = fields.actions,
            origin = "view",
            source = resolved?.source,
            touch = geometryInfo,
            window = window,
            hitPath = path,
            ext = resolved?.ext,
            children = childrenNodes,
        )
    }

    private fun isTouchBlockingCandidate(view: View): Boolean {
        return view.visibility == View.VISIBLE &&
            view.width > 0 &&
            view.height > 0 &&
            (view.isClickable || view.isLongClickable || view.isContextClickable ||
                TouchListenerLookup.hasListener(view) || customTouch.getOrPut(view.javaClass) {
                    hasCustomTouchHandling(view.javaClass)
                })
    }

    private fun appendAdapterChildren(
        target: Any,
        ctx: SnapshotContext,
        traversal: TraversalContext,
        result: MutableList<RawNode>,
    ) {
        for (child in ctx.adapters.children(target)) {
            if (!ctx.isActive()) break
            if (target is View && child is View && child.parent === target) continue
            traversal.snapshotChild(child, traversal)?.let(result::add)
        }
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

        val resolved = ctx.adapters.describe(target)
        val childrenNodes = if (resolved != null && ctx.isActive()) {
            val children = ArrayList<RawNode>()
            appendAdapterChildren(target, ctx, traversal, children)
            children.takeIf { it.isNotEmpty() }
        } else null

        return RawNode(
            id = id,
            className = className,
            simpleName = simpleName,
            role = resolved?.role,
            text = resolved?.text,
            label = resolved?.label,
            hint = resolved?.hint,
            value = resolved?.value,
            testId = resolved?.testId,
            bounds = parentBounds.toRect(),
            state = NodeState(enabled = true),
            visibility = parentVisibility,
            actions = emptyList(),
            origin = "view",
            source = resolved?.source,
            ext = resolved?.ext,
            children = childrenNodes,
        )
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

        // AndroidX layouts packaged in the app ClassLoader override onTouchEvent only to forward
        // to child Behaviors (e.g. CoordinatorLayout used as a full-screen Snackbar host). Excluding
        // by declaringClass keeps custom subclasses that override touch methods intact, while
        // avoiding blanket exemptions for DrawerLayout or scrollable containers that consume input.
        private val nonBlockingTouchContainers = setOf(
            "androidx.coordinatorlayout.widget.CoordinatorLayout",
        )

        internal fun hasCustomTouchHandling(
            viewClass: Class<*>,
            isFrameworkClass: (Class<*>) -> Boolean = { it.classLoader === View::class.java.classLoader },
        ): Boolean = listOf("dispatchTouchEvent", "onTouchEvent").any { methodName ->
            val declaringClass = viewClass.getMethod(methodName, MotionEvent::class.java).declaringClass
            !isFrameworkClass(declaringClass) && declaringClass.name !in nonBlockingTouchContainers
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
