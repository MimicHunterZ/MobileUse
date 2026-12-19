package io.github.mimichunterz.mobileuse.flutter

import android.graphics.RectF
import android.view.View
import io.flutter.embedding.android.FlutterView
import io.flutter.embedding.engine.FlutterEngine
import io.github.mimichunterz.mobileuse.core.MobileUseException
import io.github.mimichunterz.mobileuse.core.SourceLocatedHandle
import io.github.mimichunterz.mobileuse.core.NodeProvider
import io.github.mimichunterz.mobileuse.core.OverlayBlocker
import io.github.mimichunterz.mobileuse.core.PerfKeys
import io.github.mimichunterz.mobileuse.core.RectPx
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
import io.github.mimichunterz.mobileuse.protocol.TouchGeometry
import java.lang.ref.WeakReference
import java.util.WeakHashMap
import kotlin.math.ceil

private fun Rect.toRectF() = RectF(x.toFloat(), y.toFloat(), (x + width).toFloat(), (y + height).toFloat())

private fun ViewGeometry.screenPixels(rect: RectF): RectPx {
    val box = mapRect(rect)
    return RectPx(ceil(box.left).toInt(), ceil(box.top).toInt(), ceil(box.right).toInt(), ceil(box.bottom).toInt())
}

private class Mount : View.OnAttachStateChangeListener, FlutterView.FlutterEngineAttachmentListener {
    var generation = 0L
        private set

    override fun onViewAttachedToWindow(view: View) = Unit
    override fun onViewDetachedFromWindow(view: View) { generation++ }
    override fun onFlutterEngineAttachedToFlutterView(engine: FlutterEngine) = Unit
    override fun onFlutterEngineDetachedFromFlutterView() { generation++ }
}

private class FlutterAttachment(
    host: FlutterView,
    engine: FlutterEngine,
    private val mount: Mount,
) {
    private val hostRef = WeakReference(host)
    private val engineRef = WeakReference(engine)
    private val generation = mount.generation
    val isolateId = engine.dartExecutor.isolateServiceId
    val host: FlutterView? get() = hostRef.get()

    fun isCurrent(): Boolean {
        val view = host ?: return false
        val engine = engineRef.get() ?: return false
        return view.isAttachedToWindow && view.attachedFlutterEngine === engine &&
            mount.generation == generation && engine.dartExecutor.isolateServiceId == isolateId
    }
}

private class FlutterNodeHandle(
    private val attachment: FlutterAttachment,
    private val sources: FlutterSources,
    private val id: Int,
) : SourceLocatedHandle {
    override fun locate(checkActive: () -> Unit) = sources.locate(id, checkActive)
    override val target: FlutterView? get() = attachment.host
    override fun isAlive() = attachment.isCurrent()
}

public class FlutterProvider : NodeProvider {
    private val mounts = WeakHashMap<FlutterView, Mount>()

    override val id = "flutter"
    override val priority = 100
    override fun claims(host: Any) = host is FlutterView

    override fun snapshot(mount: Any, ctx: SnapshotContext, traversal: TraversalContext): RawNode {
        val host = mount as FlutterView
        val engine = checkNotNull(host.attachedFlutterEngine)
        val tracker = mounts.getOrPut(host) {
            Mount().also {
                host.addOnAttachStateChangeListener(it)
                host.addFlutterEngineAttachmentListener(it)
            }
        }
        val attachment = FlutterAttachment(host, engine, tracker)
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
            decode = { raw, checkActive ->
                trace.measureMetric("flutterDecode") { decodeTree(raw, checkActive) }
            },
        ) { snapshot ->
            if (!ctx.isActive() || !attachment.isCurrent() || attachment.isolateId != snapshot.isolateId) {
                throw MobileUseException(ErrorCode.TIMEOUT, "Flutter host changed during capture")
            }
            trace.withOwner(PerfKeys.providerOwner(id)) {
                trace.measureOwnerMetric("flutterMerge") {
                    ctx.registry.retainVirtualKeys(id, host, snapshot.liveKeys)
                    mergeRoots(engine, geometry, current, ctx, snapshot.roots, children) { localId ->
                        ctx.registry.idForVirtual(id, host, snapshot.elementKeys[localId - 1]) {
                            FlutterNodeHandle(attachment, snapshot.sources, localId)
                        }
                    }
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
        engine: FlutterEngine,
        geometry: ViewGeometry,
        current: TraversalContext,
        ctx: SnapshotContext,
        roots: List<RawNode>,
        destination: MutableList<RawNode>,
        registerId: (Int) -> Int,
    ) {
        val nodes = mutableMapOf<Int, Pair<Int, RawNode>>()
        fun register(node: RawNode) {
            check(nodes.put(node.id, registerId(node.id) to node) == null)
            node.children?.forEach(::register)
        }
        roots.forEach(::register)
        ctx.trace?.incrementCounter("flutterNodes", nodes.size)
        val mounted = mutableSetOf<View>()
        fun clipOf(node: RawNode): RectPx {
            val raw = node.ext?.get("clipRect") ?: return current.clipRect
            return geometry.screenPixels(Rect.fromJson(raw).toRectF()).intersect(current.clipRect)
        }
        fun convert(node: RawNode): RawNode {
            if (!ctx.isActive()) throw MobileUseException(ErrorCode.TIMEOUT, "Flutter capture cancelled")
            val rect = node.bounds.toRectF()
            val bounds = geometry.screenPixels(rect)
            val clip = clipOf(node)
            val visible = clip.intersect(bounds)
            val local = when (val value = node.visibility) {
                is NodeVisibilityBlocked -> value.copy(byId = nodes.getValue(value.byId).first)
                else -> value
            }
            val area = if (clip == current.clipRect) current else current.copy(clipRect = clip)
            val visibility = if (local is NodeVisibilityHidden || bounds.empty) local
                else area.visibility(bounds, node.actions.isNotEmpty(), ctx.registry) ?: local
            val nested = node.children.orEmpty().mapTo(mutableListOf(), ::convert)
            val platformId = (node.ext?.get("platformViewId") as? JsonNumber)?.toInt()
            if (platformId != null) {
                val native = checkNotNull(engine.platformViewsControllerDelegator.getPlatformViewById(platformId))
                if (mounted.add(native)) {
                    val overlays = node.ext?.get("touch")?.let { TouchGeometry.fromJson(it).blockerIds }
                        .orEmpty().map { id ->
                            val (blockerId, blocker) = nodes.getValue(id)
                            val frame = geometry.screenPixels(blocker.bounds.toRectF()).intersect(clipOf(blocker))
                            OverlayBlocker(frame, blocker.simpleName) { blockerId }
                        }
                    val next = current.copy(
                        overlayBlockers = current.overlayBlockers + overlays,
                        clipRect = visible,
                        scrollBounds = clip.takeUnless { it.empty } ?: current.scrollBounds,
                        accumulatedAlpha = if (visibility is NodeVisibilityHidden) 0f else current.accumulatedAlpha,
                    )
                    nested.add(checkNotNull(next.snapshotChild(geometry.mount(native, rect), next)))
                }
            }
            var ext = node.ext
            if (platformId != null) ext = ext?.minus("touch")
            if (ext?.containsKey("clipRect") == true) ext = ext - "clipRect"
            val touch = current.touchBounds(visible)
            val clipped = current.rectangularClip(bounds, touch)
            val blockers = current.blockerIds(touch, emptyList(), ctx.registry)
            if (clipped != null || blockers != null) {
                ext = ext.orEmpty() + ("touch" to TouchGeometry(clip = clipped, blockerIds = blockers).toJson())
            }
            return node.copy(
                id = nodes.getValue(node.id).first,
                bounds = bounds.toRect(),
                visibility = visibility,
                ext = ext,
                children = nested.takeIf { it.isNotEmpty() },
            )
        }
        roots.mapTo(destination, ::convert)
    }
}
