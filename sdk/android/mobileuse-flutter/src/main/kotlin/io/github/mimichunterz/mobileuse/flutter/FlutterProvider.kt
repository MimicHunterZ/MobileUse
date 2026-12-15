package io.github.mimichunterz.mobileuse.flutter

import android.graphics.RectF
import android.view.View
import io.flutter.embedding.android.FlutterView
import io.github.mimichunterz.mobileuse.core.MobileUseException
import io.github.mimichunterz.mobileuse.core.NodeProvider
import io.github.mimichunterz.mobileuse.core.SnapshotContext
import io.github.mimichunterz.mobileuse.core.TraversalContext
import io.github.mimichunterz.mobileuse.core.ViewGeometry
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
        ctx.deferReply(
            send = { onResult -> sendTreeRequest(engine, onResult) },
            decode = ::decodeTree,
        ) { roots ->
            if (!ctx.isActive() || !host.isAttachedToWindow || host.attachedFlutterEngine !== engine) {
                throw MobileUseException(ErrorCode.TIMEOUT, "Flutter host changed during capture")
            }
            val ids = mutableMapOf<Int, Int>()
            fun register(node: RawNode) {
                check(ids.put(node.id, ctx.registry.idFor(node)) == null)
                node.children?.forEach(::register)
            }
            roots.forEach(::register)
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
            roots.mapTo(children, ::convert)
        }
        return RawNode(
            id = ctx.registry.idFor(host),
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
}
