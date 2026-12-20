package io.github.mimichunterz.mobileuse.sdk

import android.app.Activity
import android.view.View
import io.github.mimichunterz.mobileuse.core.MainThread
import io.github.mimichunterz.mobileuse.core.MobileUseContext
import io.github.mimichunterz.mobileuse.core.MobileUseException
import io.github.mimichunterz.mobileuse.core.MobileUseModule
import io.github.mimichunterz.mobileuse.core.NodeHandle
import io.github.mimichunterz.mobileuse.core.NodeRegistry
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
import io.github.mimichunterz.mobileuse.core.WeakEvalHandle
import io.github.mimichunterz.mobileuse.core.currentCallerActive
import io.github.mimichunterz.mobileuse.core.currentNodeRegistry
import io.github.mimichunterz.mobileuse.core.currentPerformanceContext
import io.github.mimichunterz.mobileuse.core.currentRequestCheck
import io.github.mimichunterz.mobileuse.core.currentTreeCapture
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
import io.github.mimichunterz.mobileuse.protocol.RawNode
import io.github.mimichunterz.mobileuse.protocol.UiGetTreeParams
import io.github.mimichunterz.mobileuse.protocol.UiGetTreeResult
import io.github.mimichunterz.mobileuse.protocol.UiLocateParams
import io.github.mimichunterz.mobileuse.protocol.encodeRpcSuccessResponse

/** Discovered through `META-INF/services`; ServiceLoader needs the no-arg constructor. */
internal class UiModule : MobileUseModule {
    override val name: String = ProtocolMethods.UI_MODULE
    override val version: Int = 1
    override val methods: List<String> = listOf(GET_TREE, ProtocolMethods.UI_LOCATE_METHOD)

    private lateinit var capture: UiCapture

    override fun onAttach(context: MobileUseContext) {
        capture = UiCapture(context)
    }

    override suspend fun handle(
        method: String,
        params: Map<String, JsonValue>,
    ): JsonValue {
        return when (method) {
            ProtocolMethods.UI_LOCATE_METHOD -> {
                val query = decodeLocateParams(params)
                val checkActive = currentRequestCheck()
                capture.withTarget(query.localId, forEval = false) { target ->
                    when (target) {
                        is SourceLocatedHandle -> target.locate(checkActive)
                        is View -> locateXml(target, checkActive)
                        else -> LocationUnavailable("No recorded source for this node")
                    }.also { checkActive() }
                }.toJson()
            }
            GET_TREE -> getTree(currentCallerActive(), currentPerformanceContext()).toJson()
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
        val tree = getTree(callerActive, perfCtx)
        val estimated = currentNodeRegistry().currentSize.toLong() * 280L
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

    private suspend fun getTree(callerActive: () -> Boolean, perfCtx: PerformanceContext?): UiGetTreeResult {
        ensureRequestActive(callerActive)
        val (params, registry) = currentTreeCapture()
        return capture.read(params, registry, callerActive, perfCtx)
    }

    private fun decodeLocateParams(params: Map<String, JsonValue>): UiLocateParams {
        val query = try {
            UiLocateParams.fromJson(JsonObject(params))
        } catch (_: ProtocolDecodeException) {
            throw MobileUseException(ErrorCode.INVALID_ARGS, "Invalid locate request")
        }
        if (query.localId <= 0 || params.keys != query.toJson().entries.keys) {
            throw MobileUseException(ErrorCode.INVALID_ARGS, "Invalid locate request")
        }
        return query
    }

    private companion object {
        private const val GET_TREE = ProtocolMethods.UI_GET_TREE_METHOD
    }
}

internal class UiCapture(private val ctx: MobileUseContext) {
    private val viewProvider = ViewProvider(delegates = ctx.providers, adapters = ctx.adapters)

    suspend fun <T> withTarget(id: Int, forEval: Boolean, operation: (Any) -> T): T {
        val registry = currentNodeRegistry()
        val callerActive = currentCallerActive()
        val virtual = registry.isVirtual(id)
        val backgroundEval = forEval && virtual && !ctx.foregroundTracker.isForeground
        if (virtual && !backgroundEval) {
            read(UiGetTreeParams(targetIds = listOf(id)), registry, callerActive, null)
        }
        return MainThread.run {
            ensureRequestActive(callerActive)
            if (!forEval) requireForeground()
            val target = requireAttached(registry, id, backgroundEval)
            if (forEval && target is WeakEvalHandle) viewProvider.checkAdapterMembership(target, callerActive)
            operation(target)
        }
    }

    private fun requireForeground() {
        if (!ctx.foregroundTracker.isForeground) {
            throw MobileUseException(ErrorCode.APP_NOT_FOREGROUND, "Target app is currently in the background")
        }
    }

    private fun requireAttached(registry: NodeRegistry, id: Int, backgroundEval: Boolean): Any {
        val target = if (backgroundEval) {
            registry.evalHandle(id)
                ?: throw MobileUseException(ErrorCode.UNSUPPORTED, "No Android instance for this virtual node")
        } else {
            registry.requireKnown(id)
            registry.resolve(id)
        }
        val attached = when (target) {
            null -> false
            is NodeHandle -> target.isAlive()
            is View -> target.isAttachedToWindow
            is Activity -> {
                if (target.isDestroyed) throw MobileUseException(ErrorCode.STALE_REF, "Activity was destroyed")
                !target.isFinishing && PageCollector.isLivePage(target, ctx.foregroundTracker)
            }
            else -> PageCollector.isLivePage(target, ctx.foregroundTracker)
        }
        if (!attached || target == null) throw MobileUseException(ErrorCode.NOT_HITTABLE, "Node is detached")
        return target
    }

    suspend fun read(
        params: UiGetTreeParams,
        registry: NodeRegistry,
        callerActive: () -> Boolean,
        perfCtx: PerformanceContext?,
    ): UiGetTreeResult {
        ensureRequestActive(callerActive)
        params.targetIds?.forEach(registry::requireKnown)
        if (params.afterInput == true) {
            MainThread.awaitInputFrames {
                ensureRequestActive(callerActive)
                requireForeground()
            }
        }
        var snapshot: SnapshotContext? = null
        val mainDispatchedAt = if (perfCtx != null) System.nanoTime() else 0L
        var trace: PerformanceTrace? = null
        try {
            lateinit var controllers: List<PageCollector.Page>
            var pages: List<PageNode>? = null
            fun finish(roots: List<RawNode>) {
                requireForeground()
                pages = trace.measurePhase(PerfKeys.PHASE_PAGES) {
                    controllers.mapNotNull { it.resolve(registry) }.takeIf { it.isNotEmpty() }
                }
                val targets = params.targetIds ?: return
                checkUniqueTargets(targets, roots, pages.orEmpty(), callerActive) { id ->
                    requireAttached(registry, id, backgroundEval = false)
                }
            }

            val tree = MainThread.run {
                val activeTrace = perfCtx?.let { PerformanceTrace(it.requestId, mainDispatchedAt) }
                trace = activeTrace
                try {
                    ensureRequestActive(callerActive)
                    requireForeground()

                    val includeHidden = params.includeHidden ?: true
                    val screen = ScreenHelper.currentScreen(ctx.application)
                    val screenRect = RectPx(0, 0, screen.width, screen.height)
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
                    if (!snapCtx.hasPending) finish(roots)
                    UiGetTreeResult(
                        screen = screen.copy(
                            windowOrigin = origin,
                            hasWindowFocus = windowRoots.any { it.hasWindowFocus() },
                        ),
                        roots = roots,
                    )
                } finally {
                    snapshot?.recordMaxLocalId()
                    activeTrace?.recordMainInitial()
                }
            }
            val snapCtx = checkNotNull(snapshot)
            if (snapCtx.hasPending) snapCtx.drainPending { finish(tree.roots) }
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
}

internal fun checkUniqueTargets(
    targets: List<Int>,
    roots: List<RawNode>,
    pages: List<PageNode>,
    callerActive: () -> Boolean,
    verify: (Int) -> Unit,
) {
    val wanted = targets.toSet()
    val found = HashSet<Int>()
    fun visit(id: Int) {
        ensureRequestActive(callerActive)
        if (id in wanted && !found.add(id)) {
            throw MobileUseException(ErrorCode.AMBIGUOUS, "Node has multiple current matches")
        }
    }
    val nodes = ArrayDeque(roots)
    while (nodes.isNotEmpty()) {
        val node = nodes.removeLast()
        visit(node.id)
        node.children?.let(nodes::addAll)
    }
    val controllers = ArrayDeque(pages)
    while (controllers.isNotEmpty()) {
        val page = controllers.removeLast()
        visit(page.id)
        page.children?.let(controllers::addAll)
    }
    for (id in wanted) {
        verify(id)
        if (id !in found) throw MobileUseException(ErrorCode.NOT_HITTABLE, "Node is absent from the current UI")
    }
}
