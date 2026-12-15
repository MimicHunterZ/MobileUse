package io.github.mimichunterz.mobileuse.flutter

import android.graphics.RectF
import android.view.View
import io.flutter.embedding.android.FlutterView
import io.flutter.embedding.engine.FlutterEngine
import io.github.mimichunterz.mobileuse.core.MobileUseException
import io.github.mimichunterz.mobileuse.core.NodeProvider
import io.github.mimichunterz.mobileuse.core.PerfKeys
import io.github.mimichunterz.mobileuse.core.SnapshotContext
import io.github.mimichunterz.mobileuse.core.TraversalContext
import io.github.mimichunterz.mobileuse.core.ViewGeometry
import io.github.mimichunterz.mobileuse.core.measureMetric
import io.github.mimichunterz.mobileuse.core.measureOwnerMetric
import io.github.mimichunterz.mobileuse.core.withOwner
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.JsonNumber
import io.github.mimichunterz.mobileuse.protocol.NodeState
import io.github.mimichunterz.mobileuse.protocol.NodeVisibilityBlocked
import io.github.mimichunterz.mobileuse.protocol.NodeVisibilityHidden
import io.github.mimichunterz.mobileuse.protocol.RawNode
import io.github.mimichunterz.mobileuse.protocol.Rect

private fun Rect.toRectF() = RectF(x.toFloat(), y.toFloat(), (x + width).toFloat(), (y + height).toFloat())

public class FlutterProvider : NodeProvider {
    override val id = "flutter"
    override val priority = 100
    override fun claims(host: Any) = host is FlutterView

    override fun snapshot(mount: Any, ctx: SnapshotContext, traversal: TraversalContext): RawNode {
        val host = mount as FlutterView
        val engine = checkNotNull(host.attachedFlutterEngine)
        val geometry = ViewGeometry.at(host)
        val current = traversal.copy(
            clipRect = traversal.clipRect.intersect(geometry.bounds),
            accumulatedAlpha = if (host.visibility == View.VISIBLE) traversal.accumulatedAlpha * host.alpha else 0f,
        )
        val children = mutableListOf<RawNode>()
        val trace = ctx.trace
        val hostId = ctx.registry.idFor(host)
        trace?.incrementCounter("flutterHosts")
        ctx.deferReply(
            send = { onResult ->
                if (trace == null) {
                    sendTreeRequest(engine, onResult)
                } else {
                    val start = System.nanoTime()
                    sendTreeRequest(engine) { result ->
                        val elapsed = System.nanoTime() - start
                        trace.addMetric("flutterChannel.$hostId", elapsed)
                        onResult(result)
                    }
                }
            },
            decode = { raw -> trace.measureMetric("flutterDecode") { decodeTree(raw) } },
        ) { roots ->
            trace.withOwner(PerfKeys.providerOwner(id)) {
                trace.measureOwnerMetric("flutterMerge") {
                    mergeRoots(host, engine, geometry, current, ctx, roots, children)
                }
            }
        }
        return RawNode(
            id = hostId,
            className = host.javaClass.name,
            simpleName = host.javaClass.simpleName,
            bounds = geometry.bounds.toRect(),
            state = NodeState(enabled = host.isEnabled),
            actions = emptyList(),
            visibility = current.visibility(geometry.bounds, false, ctx.registry),
            origin = "view",
            children = children,
        )
    }

    private fun mergeRoots(
        host: FlutterView,
        engine: FlutterEngine,
        geometry: ViewGeometry,
        current: TraversalContext,
        ctx: SnapshotContext,
        roots: List<RawNode>,
        destination: MutableList<RawNode>,
    ) {
        if (!ctx.isActive() || !host.isAttachedToWindow || host.attachedFlutterEngine !== engine) {
            throw MobileUseException(ErrorCode.TIMEOUT, "Flutter host changed during capture")
        }
        val ids = mutableMapOf<Int, Int>()
        fun register(node: RawNode) {
            check(ids.put(node.id, ctx.registry.idFor(node)) == null)
            node.children?.forEach(::register)
        }
        roots.forEach(::register)
        ctx.trace?.incrementCounter("flutterNodes", ids.size)
        val mounted = mutableSetOf<View>()
        fun convert(node: RawNode): RawNode {
            if (!ctx.isActive()) throw MobileUseException(ErrorCode.TIMEOUT, "Flutter capture cancelled")
            val rect = node.bounds.toRectF()
            val bounds = geometry.map(rect)
            val local = when (val value = node.visibility) {
                is NodeVisibilityBlocked -> value.copy(byId = ids.getValue(value.byId))
                else -> value
            }
            val visibility = if (local is NodeVisibilityHidden || bounds.empty) local
                else current.visibility(bounds, node.actions.isNotEmpty(), ctx.registry) ?: local
            val nested = node.children.orEmpty().mapTo(mutableListOf(), ::convert)
            val platformId = (node.ext?.get("platformViewId") as? JsonNumber)?.toInt()
            if (platformId != null) {
                val native = checkNotNull(engine.platformViewsControllerDelegator.getPlatformViewById(platformId))
                if (mounted.add(native)) {
                    val clip = node.ext?.get("clipRect")?.let {
                        geometry.map(Rect.fromJson(it).toRectF()).intersect(current.clipRect)
                    } ?: current.clipRect
                    val next = current.copy(
                        clipRect = clip.intersect(bounds),
                        scrollBounds = clip.takeUnless { it.empty } ?: current.scrollBounds,
                        accumulatedAlpha = if (visibility is NodeVisibilityHidden) 0f else current.accumulatedAlpha,
                    )
                    nested.add(checkNotNull(next.snapshotChild(geometry.mount(native, rect), next)))
                }
            }
            return node.copy(
                id = ids.getValue(node.id),
                bounds = bounds.toRect(),
                visibility = visibility,
                ext = if (platformId == null) node.ext else node.ext?.minus("clipRect"),
                children = nested.takeIf { it.isNotEmpty() },
            )
        }
        roots.mapTo(destination, ::convert)
    }
}
