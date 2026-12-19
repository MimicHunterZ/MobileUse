package io.github.mimichunterz.mobileuse.sdk

import android.view.View
import io.github.mimichunterz.mobileuse.core.MainThread
import io.github.mimichunterz.mobileuse.core.MobileUseContext
import io.github.mimichunterz.mobileuse.core.MobileUseException
import io.github.mimichunterz.mobileuse.core.MobileUseModule
import io.github.mimichunterz.mobileuse.core.NodeHandle
import io.github.mimichunterz.mobileuse.core.OverlayBlocker
import io.github.mimichunterz.mobileuse.core.PerfKeys
import io.github.mimichunterz.mobileuse.core.PerformanceContext
import io.github.mimichunterz.mobileuse.core.PerformanceTrace
import io.github.mimichunterz.mobileuse.core.RectPx
import io.github.mimichunterz.mobileuse.core.ScreenHelper
import io.github.mimichunterz.mobileuse.core.SnapshotContext
import io.github.mimichunterz.mobileuse.core.SourceLocatedHandle
import io.github.mimichunterz.mobileuse.core.TraversalContext
import io.github.mimichunterz.mobileuse.core.ViewGeometry
import io.github.mimichunterz.mobileuse.core.currentCallerActive
import io.github.mimichunterz.mobileuse.core.currentNodeRegistry
import io.github.mimichunterz.mobileuse.core.currentPerformanceContext
import io.github.mimichunterz.mobileuse.core.ensureRequestActive
import io.github.mimichunterz.mobileuse.core.measurePhase
import io.github.mimichunterz.mobileuse.core.withOwner
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.JsonObject
import io.github.mimichunterz.mobileuse.protocol.JsonValue
import io.github.mimichunterz.mobileuse.protocol.LocationUnavailable
import io.github.mimichunterz.mobileuse.protocol.PageNode
import io.github.mimichunterz.mobileuse.protocol.Point
import io.github.mimichunterz.mobileuse.protocol.ProtocolConstants
import io.github.mimichunterz.mobileuse.protocol.ProtocolDecodeException
import io.github.mimichunterz.mobileuse.protocol.ProtocolMethods
import io.github.mimichunterz.mobileuse.protocol.UiGetTreeParams
import io.github.mimichunterz.mobileuse.protocol.UiGetTreeResult
import io.github.mimichunterz.mobileuse.protocol.UiLocateParams
import io.github.mimichunterz.mobileuse.protocol.encodeRpcSuccessResponse

/** Discovered through `META-INF/services`; ServiceLoader needs the no-arg constructor. */
internal class UiModule : MobileUseModule {
    override val name: String = ProtocolMethods.UI_MODULE
    override val version: Int = 1
    override val methods: List<String> = listOf(GET_TREE, ProtocolMethods.UI_LOCATE_METHOD)

    private lateinit var ctx: MobileUseContext
    private lateinit var viewProvider: ViewProvider

    override fun onAttach(context: MobileUseContext) {
        this.ctx = context
        this.viewProvider = ViewProvider(delegates = context.providers, adapters = context.adapters)
    }

    override suspend fun handle(
        method: String,
        params: Map<String, JsonValue>,
    ): JsonValue {
        return when (method) {
            ProtocolMethods.UI_LOCATE_METHOD -> {
                val query = decodeLocateParams(params)
                val registry = currentNodeRegistry()
                val active = currentCallerActive()
                val checkActive = { ensureRequestActive(active) }
                MainThread.run {
                    checkActive()
                    if (!ctx.foregroundTracker.isForeground) {
                        throw MobileUseException(ErrorCode.APP_NOT_FOREGROUND, "Target app is currently in the background")
                    }
                    if (!registry.hasSnapshot || query.generation != registry.generation) stale()
                    when (val target = registry.resolve(query.localId)) {
                        null -> LocationUnavailable("Object released")
                        is SourceLocatedHandle -> target.locate(checkActive)
                        is NodeHandle -> LocationUnavailable(
                            if (target.isAlive()) "No recorded source for this node" else "Node detached",
                        )
                        is View -> if (target.isAttachedToWindow) locateXml(target, checkActive)
                            else LocationUnavailable("View detached")
                        else -> LocationUnavailable("This node has no supported Android source location")
                    }.also { checkActive() }
                }.toJson()
            }
            GET_TREE -> {
                val perfCtx = currentPerformanceContext()
                val parsed = decodeTreeParams(params, perfCtx)
                handleGetTree(parsed, currentCallerActive(), perfCtx).toJson()
            }
            else -> throw MobileUseException(ErrorCode.UNSUPPORTED, "Unsupported ui method: $method")
        }
    }

    override suspend fun handleStream(
        requestId: String,
        method: String,
        params: Map<String, JsonValue>,
    ): ByteArray? {
        if (method != GET_TREE) return null
        val callerActive = currentCallerActive()
        val perfCtx = currentPerformanceContext()
        val parsed = decodeTreeParams(params, perfCtx)
        val tree = handleGetTree(parsed, callerActive, perfCtx)
        val estimated = maxOf(0L, (tree.maxLocalId ?: 0).toLong()) * 280L
        val capacity = minOf(maxOf(65536L, estimated), ProtocolConstants.MAX_FRAME_BYTES.toLong()).toInt()
        val encodeStart = if (perfCtx != null) System.nanoTime() else 0L
        val bytes = encodeRpcSuccessResponse(
            id = requestId,
            capacity = capacity,
            checkCancelled = { ensureRequestActive(callerActive) },
        ) { writer ->
            tree.writeJson(writer)
        }
        if (perfCtx != null) {
            perfCtx.recordEncode(
                durationNs = System.nanoTime() - encodeStart,
                frameBytes = bytes.size + 4,
            )
        }
        ensureRequestActive(callerActive)
        return bytes
    }

    private fun decodeLocateParams(params: Map<String, JsonValue>): UiLocateParams {
        val query = try {
            UiLocateParams.fromJson(JsonObject(params))
        } catch (_: ProtocolDecodeException) {
            throw MobileUseException(ErrorCode.INVALID_ARGS, "Invalid locate request")
        }
        if (query.generation.isEmpty() || query.localId <= 0 || params.keys != query.toJson().entries.keys) {
            throw MobileUseException(ErrorCode.INVALID_ARGS, "Invalid locate request")
        }
        return query
    }

    private fun decodeTreeParams(
        params: Map<String, JsonValue>,
        perfCtx: PerformanceContext?,
    ): UiGetTreeParams {
        if (perfCtx == null) return UiGetTreeParams.fromJson(JsonObject(params))
        val start = System.nanoTime()
        return try {
            UiGetTreeParams.fromJson(JsonObject(params))
        } finally {
            perfCtx.addDecodeNs(System.nanoTime() - start)
        }
    }

    private suspend fun handleGetTree(
        params: UiGetTreeParams,
        callerActive: () -> Boolean,
        perfCtx: PerformanceContext?,
    ): UiGetTreeResult {
        ensureRequestActive(callerActive)
        val registry = currentNodeRegistry()
        var snapshot: SnapshotContext? = null
        val mainDispatchedAt = if (perfCtx != null) System.nanoTime() else 0L
        var trace: PerformanceTrace? = null
        try {
            lateinit var controllers: List<PageCollector.Page>
            var pages: List<PageNode>? = null
            fun resolvePages() {
                pages = trace.measurePhase(PerfKeys.PHASE_PAGES) {
                    controllers.mapNotNull { it.resolve(registry) }.takeIf { it.isNotEmpty() }
                }
            }

            val tree = MainThread.run {
                val activeTrace = perfCtx?.let { PerformanceTrace(it.requestId, mainDispatchedAt) }
                trace = activeTrace
                try {
                    ensureRequestActive(callerActive)
                    if (!ctx.foregroundTracker.isForeground) {
                        throw MobileUseException(
                            ErrorCode.APP_NOT_FOREGROUND,
                            "Target app is currently in the background",
                        )
                    }

                    val includeHidden = params.includeHidden ?: true
                    val screen = ScreenHelper.currentScreen(ctx.application)
                    val screenRect = RectPx(0, 0, screen.width, screen.height)
                    registry.beginSnapshot()
                    val snapCtx = SnapshotContext(registry, includeHidden, activeTrace, callerActive)
                    snapshot = snapCtx
                    val (windowRoots, windows) = activeTrace.measurePhase(PerfKeys.PHASE_WINDOW_ROOTS) {
                        collectWindowRoots()
                    }
                    val frame = windows.first().bounds
                    val origin = if (frame.left == 0 && frame.top == 0) null else Point(frame.left.toDouble(), frame.top.toDouble())
                    val roots = activeTrace.withOwner(PerfKeys.OWNER_VIEW) {
                        windowRoots.mapIndexedNotNull { index, root ->
                            snapCtx.checkActive("Capture cancelled")
                            val clip = screenRect.intersect(windows[index].bounds)
                            val above = (windowRoots.lastIndex downTo index + 1).filter {
                                WindowRoots.touchable(windowRoots[it]) && !windows[it].bounds.intersect(clip).empty
                            }
                            val modal = above.firstOrNull { WindowRoots.isModalWindow(windowRoots[it]) }
                            val overlays = above.map { windows[it] }
                            val traversal = TraversalContext(screenRect, clip, null, 1f, modal?.let(windows::get), overlays) { child, next ->
                                viewProvider.dispatch(child, snapCtx, next, null, null, null)
                            }
                            traversal.snapshotChild(root, traversal)
                        }
                    }
                    snapCtx.checkActive("Capture cancelled")
                    controllers = activeTrace.measurePhase(PerfKeys.PHASE_PAGES) {
                        PageCollector.collect(ctx.foregroundTracker, registry)
                    }
                    snapCtx.checkActive("Capture cancelled")
                    if (!snapCtx.hasPending) resolvePages()
                    UiGetTreeResult(
                        screen = screen.copy(
                            windowOrigin = origin,
                            hasWindowFocus = windowRoots.any { it.hasWindowFocus() },
                        ),
                        roots = roots,
                        generation = registry.generation,
                    )
                } finally {
                    snapshot?.recordMaxLocalId()
                    activeTrace?.recordMainInitial()
                }
            }
            val snapCtx = checkNotNull(snapshot)
            if (snapCtx.hasPending) snapCtx.drainPending(::resolvePages)
            snapCtx.checkActive("Capture expired")
            return tree.copy(pages = pages, maxLocalId = snapCtx.maxLocalId)
        } finally {
            perfCtx?.recordCapture(trace, mainDispatchedAt, snapshot?.maxLocalId ?: 0)
        }
    }

    private fun collectWindowRoots(): Pair<List<View>, List<OverlayBlocker>> {
        val windowRoots = WindowRoots.activeWindowRoots(ctx.foregroundTracker)
        if (windowRoots.isEmpty()) {
            throw MobileUseException(
                ErrorCode.APP_NOT_FOREGROUND,
                "No active attached windows found for app",
            )
        }
        val windows = windowRoots.map { root ->
            OverlayBlocker(ViewGeometry.at(root).bounds, ViewProvider.resolveSimpleName(root.javaClass)) {
                it.idFor(root)
            }
        }
        return windowRoots to windows
    }

    private companion object {
        private fun stale(): Nothing = throw MobileUseException(ErrorCode.STALE_REF, "Snapshot expired; run tree again")
        private const val GET_TREE = ProtocolMethods.UI_GET_TREE_METHOD
    }
}
