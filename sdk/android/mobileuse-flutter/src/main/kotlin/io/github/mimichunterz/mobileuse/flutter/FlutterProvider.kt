package io.github.mimichunterz.mobileuse.flutter

import android.graphics.RectF
import android.view.View
import android.view.inputmethod.InputConnection
import io.flutter.embedding.android.FlutterView
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.editing.InputConnectionAdaptor
import io.github.mimichunterz.mobileuse.core.InputConnectionGuard
import io.github.mimichunterz.mobileuse.core.MobileUseException
import io.github.mimichunterz.mobileuse.core.SourceLocatedHandle
import io.github.mimichunterz.mobileuse.core.NodeProvider
import io.github.mimichunterz.mobileuse.core.OverlayBlocker
import io.github.mimichunterz.mobileuse.core.PerfKeys
import io.github.mimichunterz.mobileuse.core.RectPx
import io.github.mimichunterz.mobileuse.core.SnapshotContext
import io.github.mimichunterz.mobileuse.core.TraversalContext
import io.github.mimichunterz.mobileuse.core.ViewGeometry
import io.github.mimichunterz.mobileuse.core.WeakEvalHandle
import io.github.mimichunterz.mobileuse.core.measureMetric
import io.github.mimichunterz.mobileuse.core.measureOwnerMetric
import io.github.mimichunterz.mobileuse.core.withOwner
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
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

internal class FlutterMount : View.OnAttachStateChangeListener, FlutterView.FlutterEngineAttachmentListener {
    var generation = 0L
        private set

    override fun onViewAttachedToWindow(view: View) = Unit
    override fun onViewDetachedFromWindow(view: View) { generation++ }
    override fun onFlutterEngineAttachedToFlutterView(engine: FlutterEngine) = Unit
    override fun onFlutterEngineDetachedFromFlutterView() { generation++ }

    fun errorSince(expectedGeneration: Long, attached: Boolean, engineChanged: Boolean): ErrorCode? = when {
        engineChanged -> ErrorCode.STALE_REF
        !attached || generation != expectedGeneration -> ErrorCode.NOT_HITTABLE
        else -> null
    }
}

internal interface FlutterEvalTarget : WeakEvalHandle {
    val elementId: Int
    fun resolveChannel(): FlutterEvalChannel?
}

private class FlutterAttachment(
    host: FlutterView,
    engine: FlutterEngine,
    private val mount: FlutterMount,
) {
    private val hostRef = WeakReference(host)
    private val engineRef = WeakReference(engine)
    private val generation = mount.generation
    val isolateId = engine.dartExecutor.isolateServiceId
    val host: FlutterView? get() = hostRef.get()

    private fun mountError(view: FlutterView, engine: FlutterEngine): ErrorCode? {
        val attachedEngine = view.attachedFlutterEngine
        return mount.errorSince(
            expectedGeneration = generation,
            attached = view.isAttachedToWindow && attachedEngine != null,
            engineChanged = (attachedEngine != null && attachedEngine !== engine) ||
                engine.dartExecutor.isolateServiceId != isolateId,
        )
    }

    fun isCurrent(): Boolean {
        val view = host ?: return false
        val engine = engineRef.get() ?: return false
        return mountError(view, engine) == null
    }

    fun resolveChannel(): FlutterEvalChannel? {
        val view = host ?: return null
        val engine = engineRef.get() ?: return null
        val channel = engine.mobileUseBridge ?: return null
        val error = mountError(view, engine)
        if (error != null) throw evalNotStarted(error, "Cannot verify the original Flutter host attachment")
        return channel
    }
}

private class FlutterEvalHandle(
    private val attachment: FlutterAttachment,
    override val elementId: Int,
) : FlutterEvalTarget {
    override val target: FlutterView? get() = attachment.host
    override fun isAlive() = attachment.isCurrent()
    override fun resolveChannel(): FlutterEvalChannel? = attachment.resolveChannel()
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

public class FlutterProvider : NodeProvider, InputConnectionGuard {
    private val mounts = WeakHashMap<FlutterView, FlutterMount>()

    override val id = "flutter"
    override val priority = 100
    override fun claims(host: Any) = host is FlutterView

    override fun checkInputConnection(view: View, connection: InputConnection) {
        if (view is FlutterView && connection is InputConnectionAdaptor) {
            checkFlutterEditor(view, connection)
        }
    }

    override fun snapshot(mount: Any, ctx: SnapshotContext, traversal: TraversalContext): RawNode {
        val host = mount as FlutterView
        val engine = checkNotNull(host.attachedFlutterEngine)
        val tracker = mounts.getOrPut(host) {
            FlutterMount().also {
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
                    val ids = snapshot.preorder.associateBy(RawNode::id) { node ->
                        val index = node.id - 1
                        ctx.registry.idForVirtual(
                            id,
                            host,
                            snapshot.elementKeys[index],
                            FlutterEvalHandle(attachment, snapshot.elementIds[index]),
                        ) {
                            FlutterNodeHandle(attachment, snapshot.sources, node.id)
                        }
                    }
                    mergeRoots(engine, geometry, current, ctx, snapshot, children, ids)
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
        snapshot: FlutterSnapshot,
        destination: MutableList<RawNode>,
        ids: Map<Int, Int>,
    ) {
        ctx.trace?.incrementCounter("flutterNodes", ids.size)
        val mounted = mutableSetOf<View>()
        fun clipOf(node: RawNode): RectPx {
            val raw = node.flutter?.clipRect ?: return current.clipRect
            return geometry.screenPixels(raw.toRectF()).intersect(current.clipRect)
        }
        fun convert(node: RawNode): RawNode {
            if (!ctx.isActive()) throw MobileUseException(ErrorCode.TIMEOUT, "Flutter capture cancelled")
            val rect = node.bounds.toRectF()
            val bounds = geometry.screenPixels(rect)
            val clip = clipOf(node)
            val visible = clip.intersect(bounds)
            val local = when (val value = node.visibility) {
                is NodeVisibilityBlocked -> value.copy(byId = ids.getValue(value.byId))
                else -> value
            }
            val area = if (clip == current.clipRect) current else current.copy(clipRect = clip)
            val visibility = if (local is NodeVisibilityHidden || bounds.empty) local
                else area.visibility(bounds, node.actions.isNotEmpty(), ctx.registry) ?: local
            val nested = node.children.orEmpty().mapTo(mutableListOf(), ::convert)
            val platformId = node.flutter?.platformViewId?.let(Math::toIntExact)
            if (platformId != null) {
                // Match Flutter's delegator order using APIs shared with Flutter 3.35.
                val native = checkNotNull(
                    engine.platformViewsController2.getPlatformViewById(platformId)
                        ?: engine.platformViewsController.getPlatformViewById(platformId)
                )
                if (mounted.add(native)) {
                    val overlays = node.touch?.blockerIds
                        .orEmpty().map { id ->
                            val blockerId = ids.getValue(id)
                            val blocker = snapshot.preorder[id - 1]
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
            val touch = current.touchBounds(visible)
            val clipped = current.rectangularClip(bounds, touch)
            val blockers = current.blockerIds(touch, emptyList(), ctx.registry)
            val geometryInfo = if (clipped != null || blockers != null) {
                TouchGeometry(clip = clipped, blockerIds = blockers)
            } else node.touch.takeIf { platformId == null }
            return node.copy(
                id = ids.getValue(node.id),
                bounds = bounds.toRect(),
                visibility = visibility,
                flutter = node.flutter?.copy(clipRect = null),
                touch = geometryInfo,
                children = nested.takeIf { it.isNotEmpty() },
            )
        }
        snapshot.roots.mapTo(destination, ::convert)
    }
}
