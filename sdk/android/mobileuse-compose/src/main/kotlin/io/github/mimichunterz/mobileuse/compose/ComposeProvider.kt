package io.github.mimichunterz.mobileuse.compose

import android.view.View
import android.view.ViewGroup
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.layout.LayoutInfo
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.node.RootForTest
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsConfiguration
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getAllSemanticsNodes
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.state.ToggleableState
import io.github.mimichunterz.mobileuse.core.NodeHandle
import io.github.mimichunterz.mobileuse.core.NodeProvider
import io.github.mimichunterz.mobileuse.core.OverlayBlocker
import io.github.mimichunterz.mobileuse.core.RectPx
import io.github.mimichunterz.mobileuse.core.SnapshotContext
import io.github.mimichunterz.mobileuse.core.TraversalContext
import io.github.mimichunterz.mobileuse.core.ViewGeometry
import io.github.mimichunterz.mobileuse.core.measureOwnerMetric
import io.github.mimichunterz.mobileuse.protocol.NodeActionKind
import io.github.mimichunterz.mobileuse.protocol.NodeState
import io.github.mimichunterz.mobileuse.protocol.NodeVisibilityHidden
import io.github.mimichunterz.mobileuse.protocol.RawNode
import java.lang.ref.WeakReference
import java.util.IdentityHashMap
import kotlin.math.abs
import kotlin.math.roundToInt

private const val ORIGIN = "compose"

class ComposeProvider : NodeProvider {
    override val id = ORIGIN
    override val priority = 100

    override fun claims(host: Any) = host is ViewGroup && host is RootForTest

    override fun snapshot(mount: Any, ctx: SnapshotContext, traversal: TraversalContext): RawNode? {
        val host = mount as ViewGroup
        val root = (host as RootForTest).semanticsOwner.unmergedRootSemanticsNode
        val alpha = if (host.visibility == View.VISIBLE) host.alpha * traversal.accumulatedAlpha else 0f
        return Capture(host, ctx).snapshot(root, traversal.copy(accumulatedAlpha = alpha))
    }
}

internal class ComposeNodeHandle(host: View, layout: LayoutInfo) : NodeHandle {
    private val ref = WeakReference(host)
    private val layoutRef = WeakReference(layout)
    private val id = layout.semanticsId
    override val target: View? get() = ref.get()

    override fun isAlive(): Boolean {
        val layout = layoutRef.get() ?: return false
        val host = target?.takeIf { it.isAttachedToWindow } as? RootForTest ?: return false
        if (!layout.isAttached || !layout.isPlaced || layout.isDeactivated || layout.semanticsId != id) return false
        return host.semanticsOwner.getAllSemanticsNodes(mergingEnabled = false).any { it.layoutInfo === layout } ||
            LayoutAccess.of(layout).actions(layout).hasGesture
    }
}

private class Entry(
    val layout: LayoutInfo,
    val node: SemanticsNode?,
    val modifiers: ModifierActions,
    val bounds: RectPx,
    val visible: RectPx,
) {
    val children = mutableListOf<Entry>()
    val config = node?.config ?: SemanticsConfiguration()
    val role = config.getOrNull(SemanticsProperties.Role)?.toString()
    val name = role?.let { "Compose.$it" } ?: "ComposeNode"
    val actions = config.actions(modifiers)
    val intercepts = actions.isNotEmpty() || config.contains(SemanticsActions.OnClick) ||
        config.contains(SemanticsActions.OnLongClick) || config.contains(SemanticsActions.SetText) ||
        config.contains(SemanticsActions.ScrollBy) || config.contains(SemanticsActions.ScrollToIndex)
    val textLeaf get() = children.isEmpty() && config.contains(SemanticsProperties.Text)

    fun isHintFor(editor: Entry): Boolean {
        if (!textLeaf || actions.isNotEmpty() || NodeActionKind.SET_TEXT !in editor.actions) return false
        if (editor.config.getOrNull(SemanticsProperties.EditableText)?.text != "") return false
        return layout.parentInfo === editor.layout.parentInfo &&
            !visible.empty && visible.intersect(editor.visible) == visible
    }
}

internal fun SemanticsConfiguration.actions(modifiers: ModifierActions) = buildList {
    if (this@actions.contains(SemanticsProperties.Disabled)) return@buildList
    if (getOrNull(SemanticsActions.OnClick)?.action != null) add(NodeActionKind.CLICK)
    if (modifiers.doubleClick) add(NodeActionKind.DOUBLE_CLICK)
    if (getOrNull(SemanticsActions.OnLongClick)?.action != null) add(NodeActionKind.LONG_CLICK)
    if (modifiers.drag) add(NodeActionKind.DRAG)
    if (getOrNull(SemanticsActions.SetText)?.action != null) add(NodeActionKind.SET_TEXT)
    if (getOrNull(SemanticsActions.ScrollBy)?.action != null ||
        getOrNull(SemanticsActions.ScrollToIndex)?.action != null
    ) add(NodeActionKind.SCROLL)
    if (getOrNull(SemanticsActions.SetProgress)?.action != null) add(NodeActionKind.SET_PROGRESS)
    if (getOrNull(SemanticsActions.Expand)?.action != null) add(NodeActionKind.EXPAND)
    if (getOrNull(SemanticsActions.Collapse)?.action != null) add(NodeActionKind.COLLAPSE)
    if (getOrNull(SemanticsActions.Dismiss)?.action != null) add(NodeActionKind.DISMISS)
}

private class Capture(private val host: ViewGroup, private val ctx: SnapshotContext) {
    private val origin = IntArray(2).also { host.rootView.getLocationOnScreen(it) }
    private val interop = mutableMapOf<Int, View>()
    private val remaining = mutableListOf<View>()

    fun snapshot(root: SemanticsNode, traversal: TraversalContext): RawNode? {
        val trace = ctx.trace
        trace?.incrementCounter("composeHosts")
        val entries = mutableListOf<Entry>()
        class Pending(val layout: LayoutInfo, val parent: Entry)
        val tree = trace.measureOwnerMetric("composeCollect") {
            val access = LayoutAccess.of(root.layoutInfo)
            val semantics = IdentityHashMap<LayoutInfo, SemanticsNode>()
            val pending = ArrayDeque<Pending>()
            val rootLayout = root.layoutInfo
            if (!rootLayout.isPlaced || rootLayout.isDeactivated) return@measureOwnerMetric null
            val top = entry(rootLayout, root, access.actions(rootLayout))
            fun enqueue(layout: LayoutInfo, node: SemanticsNode?, parent: Entry) {
                node?.children?.forEach { semantics[it.layoutInfo] = it }
                access.forEachReversed(layout) { child -> pending.addLast(Pending(child, parent)) }
            }
            enqueue(rootLayout, root, top)
            var nodeCount = 1
            while (pending.isNotEmpty()) {
                if (!ctx.isActive()) return@measureOwnerMetric null
                val next = pending.removeLast()
                val layout = next.layout
                val parent = next.parent
                if (!layout.isPlaced || layout.isDeactivated) continue
                val node = semantics.remove(layout)
                val modifiers = access.actions(layout)
                if (node == null && !modifiers.hasGesture) {
                    enqueue(layout, null, parent)
                    continue
                }
                val current = entry(layout, node, modifiers)
                parent.children.add(current)
                if (node != null) entries.add(current)
                nodeCount++
                enqueue(layout, node, current)
            }
            trace?.incrementCounter("composeNodes", nodeCount)
            top
        } ?: return null
        trace.measureOwnerMetric("composeInterop") {
            val views = embeddedViews(host)
            if (views.isNotEmpty()) {
                val matches = matchViews(entries.map { it.bounds }, views.map { ViewGeometry.at(it).bounds })
                for ((i, view) in views.withIndex()) {
                    val match = matches[i]
                    if (match == null) remaining.add(view) else interop[entries[match].layout.semanticsId] = view
                }
            }
        }
        return trace.measureOwnerMetric("composeRender") { render(tree, traversal) }
    }

    private fun entry(layout: LayoutInfo, node: SemanticsNode?, modifiers: ModifierActions): Entry {
        val clip = node?.boundsInWindow ?: layout.coordinates.boundsInWindow()
        val visible = rect(clip.left, clip.top, clip.right, clip.bottom)
        return Entry(layout, node, modifiers, layoutBounds(layout), visible)
    }

    private fun rect(left: Float, top: Float, right: Float, bottom: Float) = RectPx(
        left.roundToInt() + origin[0], top.roundToInt() + origin[1],
        right.roundToInt() + origin[0], bottom.roundToInt() + origin[1],
    )

    private fun layoutBounds(layout: LayoutInfo): RectPx {
        val coordinates = layout.coordinates
        val w = coordinates.size.width.toFloat()
        val h = coordinates.size.height.toFloat()
        val corners = arrayOf(Offset.Zero, Offset(w, 0f), Offset(0f, h), Offset(w, h)).map(coordinates::localToWindow)
        return rect(corners.minOf { it.x }, corners.minOf { it.y }, corners.maxOf { it.x }, corners.maxOf { it.y })
    }

    private fun id(entry: Entry): Int {
        if (entry.node?.isRoot == true) return ctx.registry.idFor(host)
        val key = entry.layout.semanticsId
        return ctx.registry.idForVirtual(ORIGIN, host, key.toString()) { ComposeNodeHandle(host, entry.layout) }
    }

    private fun render(entry: Entry, traversal: TraversalContext): RawNode? {
        if (!ctx.isActive()) return null
        val id = id(entry)
        val config = entry.config
        val scrollable = config.contains(SemanticsProperties.VerticalScrollAxisRange) ||
            config.contains(SemanticsProperties.HorizontalScrollAxisRange) || NodeActionKind.SCROLL in entry.actions
        val clip = traversal.clipRect.intersect(entry.visible)
        val current = traversal.copy(clipRect = clip)
        val visibility = if (entry.layout.width <= 0 || entry.layout.height <= 0) {
            NodeVisibilityHidden
        } else {
            current.visibility(entry.bounds, entry.intercepts || entry.textLeaf, ctx.registry)
        }
        val next = if (scrollable && !clip.empty) traversal.copy(scrollBounds = clip) else traversal
        val children = mutableListOf<RawNode>()
        val above = mutableListOf<OverlayBlocker>()
        var previous: Entry? = null
        for (child in entry.children.asReversed()) {
            if (!ctx.isActive()) return null
            val childCtx = next.forChild(above)
            // An empty editor may draw its hint as a separate text sibling underneath.
            val editor = previous
            val context = if (editor != null && child.isHintFor(editor) &&
                above.lastOrNull()?.resolveId?.invoke(ctx.registry) == id(editor)
            ) {
                childCtx.copy(overlayBlockers = childCtx.overlayBlockers.dropLast(1))
            } else childCtx
            render(child, context)?.let(children::add)
            previous = child
        }
        traversal.publishBlockers(clip, entry.name, id, entry.intercepts, above)
        children.reverse()
        val native = next.copy(clipRect = clip)
        interop[entry.layout.semanticsId]?.let { native.snapshotChild(it, native)?.let(children::add) }
        if (entry.node?.isRoot == true) {
            for (view in remaining) native.snapshotChild(view, native)?.let(children::add)
        }
        val text = config.getOrNull(SemanticsProperties.EditableText)?.text
            ?: config.getOrNull(SemanticsProperties.Text)?.joinToString("\n") { it.text }
        val label = config.getOrNull(SemanticsProperties.ContentDescription)?.joinToString(", ")
        val value = config.getOrNull(SemanticsProperties.StateDescription)
            ?: config.getOrNull(SemanticsProperties.ProgressBarRangeInfo)?.let { "${it.current}/${it.range.endInclusive}" }
        val checked = when (config.getOrNull(SemanticsProperties.ToggleableState)) {
            ToggleableState.On -> true
            ToggleableState.Off -> false
            else -> null
        }
        return RawNode(
            id = id, className = entry.name, simpleName = entry.name, role = entry.role,
            text = text, label = label?.takeUnless { it == text }, value = value,
            testId = config.getOrNull(SemanticsProperties.TestTag),
            bounds = entry.bounds.toRect(),
            state = NodeState(
                enabled = !config.contains(SemanticsProperties.Disabled),
                checked = checked,
                selected = config.getOrNull(SemanticsProperties.Selected),
                focused = config.getOrNull(SemanticsProperties.Focused),
                scrollable = scrollable.takeIf { it },
            ),
            visibility = visibility, actions = entry.actions, origin = ORIGIN,
            ext = if (NodeActionKind.DRAG in entry.actions) entry.modifiers.extensions() else null,
            children = children.takeIf { it.isNotEmpty() },
        )
    }
}

private fun embeddedViews(host: ViewGroup): List<View> = buildList {
    for (i in 0 until host.childCount) {
        val container = host.getChildAt(i) as? ViewGroup ?: continue
        for (j in 0 until container.childCount) {
            val holder = container.getChildAt(j) as? ViewGroup ?: continue
            if (holder.childCount == 1) add(holder.getChildAt(0))
        }
    }
}

internal fun matchViews(nodes: List<RectPx>, views: List<RectPx>): Map<Int, Int> {
    val candidates = views.map { view ->
        nodes.indices.filter { i ->
            val node = nodes[i]
            abs(view.left - node.left) <= 2 && abs(view.right - node.right) <= 2 &&
                abs(view.top - node.top) <= 2 && abs(view.bottom - node.bottom) <= 2
        }
    }
    val counts = candidates.flatten().groupingBy { it }.eachCount()
    return buildMap {
        for ((i, matches) in candidates.withIndex()) {
            val node = matches.singleOrNull() ?: continue
            if (counts[node] == 1) put(i, node)
        }
    }
}
