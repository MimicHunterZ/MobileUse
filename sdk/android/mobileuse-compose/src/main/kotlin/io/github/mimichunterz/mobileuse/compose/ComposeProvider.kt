package io.github.mimichunterz.mobileuse.compose

import android.view.View
import android.view.ViewGroup
import androidx.compose.ui.geometry.Offset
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

internal class ComposeNodeHandle(host: View, private val id: Int) : NodeHandle {
    private val ref = WeakReference(host)
    override val target: View? get() = ref.get()

    override fun isAlive(): Boolean {
        val host = target?.takeIf { it.isAttachedToWindow } as? RootForTest ?: return false
        return host.semanticsOwner.getAllSemanticsNodes(mergingEnabled = false).any { it.id == id }
    }
}

private class Entry(
    val node: SemanticsNode,
    val bounds: RectPx,
    val visible: RectPx,
    val children: List<Entry>,
) {
    val config = node.config
    val role = config.getOrNull(SemanticsProperties.Role)?.toString()
    val name = role?.let { "Compose.$it" } ?: "ComposeNode"
    val actions = config.actions()
    val textLeaf = children.isEmpty() && config.contains(SemanticsProperties.Text)

    fun isHintFor(editor: Entry): Boolean {
        if (!textLeaf || actions.isNotEmpty() || NodeActionKind.SET_TEXT !in editor.actions) return false
        if (editor.config.getOrNull(SemanticsProperties.EditableText)?.text != "") return false
        return node.layoutInfo.parentInfo === editor.node.layoutInfo.parentInfo &&
            !visible.empty && visible.intersect(editor.visible) == visible
    }
}

internal fun SemanticsConfiguration.actions() = buildList<NodeActionKind> {
    if (this@actions.contains(SemanticsActions.OnClick)) add(NodeActionKind.CLICK)
    if (this@actions.contains(SemanticsActions.OnLongClick)) add(NodeActionKind.LONG_CLICK)
    if (this@actions.contains(SemanticsActions.SetText)) add(NodeActionKind.SET_TEXT)
    if (this@actions.contains(SemanticsActions.ScrollBy) || this@actions.contains(SemanticsActions.ScrollToIndex)) add(NodeActionKind.SCROLL)
}

private class Capture(private val host: ViewGroup, private val ctx: SnapshotContext) {
    private val origin = IntArray(2).also { host.rootView.getLocationOnScreen(it) }
    private val interop = mutableMapOf<Int, View>()
    private val remaining = mutableListOf<View>()

    fun snapshot(root: SemanticsNode, traversal: TraversalContext): RawNode? {
        val trace = ctx.trace
        trace?.incrementCounter("composeHosts")
        val entries = mutableListOf<Entry>()
        fun collect(node: SemanticsNode): Entry? {
            if (!ctx.isActive() || !node.layoutInfo.isPlaced) return null
            val bounds = layoutBounds(node)
            val clip = node.boundsInWindow
            val visible = rect(clip.left, clip.top, clip.right, clip.bottom)
            val entry = Entry(node, bounds, visible, node.children.mapNotNull(::collect))
            if (node !== root) entries.add(entry)
            return entry
        }
        val tree = trace.measureOwnerMetric("composeCollect") { collect(root) } ?: return null
        trace?.incrementCounter("composeNodes", entries.size + 1)
        trace.measureOwnerMetric("composeInterop") {
            val views = embeddedViews(host)
            if (views.isNotEmpty()) {
                val matches = matchViews(entries.map { it.bounds }, views.map { ViewGeometry.at(it).bounds })
                for ((i, view) in views.withIndex()) {
                    val match = matches[i]
                    if (match == null) remaining.add(view) else interop[entries[match].node.id] = view
                }
            }
        }
        return trace.measureOwnerMetric("composeRender") { render(tree, traversal) }
    }

    private fun rect(left: Float, top: Float, right: Float, bottom: Float) = RectPx(
        left.roundToInt() + origin[0], top.roundToInt() + origin[1],
        right.roundToInt() + origin[0], bottom.roundToInt() + origin[1],
    )

    private fun layoutBounds(node: SemanticsNode): RectPx {
        val coordinates = node.layoutInfo.coordinates
        if (!coordinates.isAttached) {
            val pos = node.positionInWindow
            return rect(pos.x, pos.y, pos.x + node.size.width, pos.y + node.size.height)
        }
        val w = coordinates.size.width.toFloat()
        val h = coordinates.size.height.toFloat()
        val corners = arrayOf(Offset.Zero, Offset(w, 0f), Offset(0f, h), Offset(w, h)).map(coordinates::localToWindow)
        return rect(corners.minOf { it.x }, corners.minOf { it.y }, corners.maxOf { it.x }, corners.maxOf { it.y })
    }

    private fun id(entry: Entry): Int {
        if (entry.node.isRoot) return ctx.registry.idFor(host)
        val key = entry.node.id
        return ctx.registry.idForVirtual(ORIGIN, host, key.toString()) { ComposeNodeHandle(host, key) }
    }

    private fun render(entry: Entry, traversal: TraversalContext): RawNode? {
        if (!ctx.isActive()) return null
        val id = id(entry)
        val config = entry.config
        val scrollable = config.contains(SemanticsProperties.VerticalScrollAxisRange) ||
            config.contains(SemanticsProperties.HorizontalScrollAxisRange) || NodeActionKind.SCROLL in entry.actions
        val clip = traversal.clipRect.intersect(entry.visible)
        val current = traversal.copy(clipRect = clip)
        val visibility = if (entry.node.size.width <= 0 || entry.node.size.height <= 0) {
            NodeVisibilityHidden
        } else {
            current.visibility(entry.bounds, entry.actions.isNotEmpty() || entry.textLeaf, ctx.registry)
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
        traversal.publishBlockers(clip, entry.name, id, entry.actions.isNotEmpty(), above)
        children.reverse()
        val native = next.copy(clipRect = clip)
        interop[entry.node.id]?.let { native.snapshotChild(it, native)?.let(children::add) }
        if (entry.node.isRoot) {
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
