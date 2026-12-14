package io.github.mimichunterz.mobileuse.sdk

import android.os.SystemClock
import io.github.mimichunterz.mobileuse.core.MainThread
import io.github.mimichunterz.mobileuse.core.MobileUseContext
import io.github.mimichunterz.mobileuse.core.MobileUseException
import io.github.mimichunterz.mobileuse.core.MobileUseModule
import io.github.mimichunterz.mobileuse.core.OverlayBlocker
import io.github.mimichunterz.mobileuse.core.RectPx
import io.github.mimichunterz.mobileuse.core.RequestCancellation
import io.github.mimichunterz.mobileuse.core.ScreenHelper
import io.github.mimichunterz.mobileuse.core.SnapshotContext
import io.github.mimichunterz.mobileuse.core.TraversalContext
import io.github.mimichunterz.mobileuse.core.ViewGeometry
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.JsonObject
import io.github.mimichunterz.mobileuse.protocol.JsonValue
import io.github.mimichunterz.mobileuse.protocol.Point
import io.github.mimichunterz.mobileuse.protocol.ProtocolConstants
import io.github.mimichunterz.mobileuse.protocol.ProtocolMethods
import io.github.mimichunterz.mobileuse.protocol.UiGetTreeParams
import io.github.mimichunterz.mobileuse.protocol.UiGetTreeResult
import io.github.mimichunterz.mobileuse.protocol.encodeRpcSuccessResponse
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

/** Discovered through `META-INF/services`; ServiceLoader needs the no-arg constructor. */
internal class UiModule : MobileUseModule {
    override val name: String = ProtocolMethods.UI_MODULE
    override val version: Int = 2
    override val methods: List<String> = listOf(GET_TREE)

    private lateinit var ctx: MobileUseContext
    private lateinit var viewProvider: ViewProvider

    override fun onAttach(context: MobileUseContext) {
        this.ctx = context
        this.viewProvider = ViewProvider(delegates = context.providers, adapters = context.adapters)
    }

    override fun handle(
        method: String,
        params: Map<String, JsonValue>,
        cancellation: RequestCancellation,
    ): JsonValue {
        return when (method) {
            GET_TREE -> handleGetTree(UiGetTreeParams.fromJson(JsonObject(params)), cancellation).toJson()
            else -> throw MobileUseException(ErrorCode.UNSUPPORTED, "Unsupported ui method: $method")
        }
    }

    override fun handleStream(
        requestId: String,
        method: String,
        params: Map<String, JsonValue>,
        cancellation: RequestCancellation,
    ): ByteArray? {
        if (method != GET_TREE) return null
        val tree = handleGetTree(UiGetTreeParams.fromJson(JsonObject(params)), cancellation)
        val estimated = maxOf(0L, (tree.maxLocalId ?: 0).toLong()) * 280L
        val capacity = minOf(maxOf(65536L, estimated), ProtocolConstants.MAX_FRAME_BYTES.toLong()).toInt()
        return encodeRpcSuccessResponse(
            id = requestId,
            capacity = capacity,
            checkCancelled = { checkNotCancelled(cancellation) },
        ) { writer ->
            tree.writeJson(writer)
        }
    }

    private fun handleGetTree(
        params: UiGetTreeParams,
        cancellation: RequestCancellation,
    ): UiGetTreeResult {
        checkNotCancelled(cancellation)
        val deadline = SystemClock.elapsedRealtime() + 2_000L
        fun remaining(): Long {
            checkNotCancelled(cancellation)
            val ms = deadline - SystemClock.elapsedRealtime()
            if (ms <= 0) throw MobileUseException(ErrorCode.TIMEOUT, "Capture timed out")
            return ms
        }
        lateinit var snapCtx: SnapshotContext
        val tree = MainThread.runBlocking(remaining()) { abandoned ->
            checkNotCancelled(cancellation)
            if (!ctx.foregroundTracker.isForeground) {
                throw MobileUseException(
                    ErrorCode.APP_NOT_FOREGROUND,
                    "Target app is currently in the background",
                )
            }

            val includeHidden = params.includeHidden ?: true
            val screen = ScreenHelper.currentScreen(ctx.application)
            val screenRect = RectPx(0, 0, screen.width, screen.height)
            val registry = ctx.registry
            registry.beginSnapshot()
            snapCtx = SnapshotContext(registry, includeHidden, cancellation) {
                abandoned() || SystemClock.elapsedRealtime() >= deadline
            }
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
            val frame = windows.first().bounds
            val origin = if (frame.left == 0 && frame.top == 0) null else Point(frame.left.toDouble(), frame.top.toDouble())
            val roots = windowRoots.mapIndexedNotNull { index, root ->
                if (!snapCtx.isActive()) throw MobileUseException(ErrorCode.TIMEOUT, "Capture cancelled")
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
            if (!snapCtx.isActive()) throw MobileUseException(ErrorCode.TIMEOUT, "Capture cancelled")
            val pages = PageCollector.collect(ctx.foregroundTracker, registry)
            checkNotCancelled(cancellation)
            UiGetTreeResult(
                screen = screen.copy(
                    windowOrigin = origin,
                    hasWindowFocus = if (params.includeWindowFocus == true) windowRoots.any { it.hasWindowFocus() } else null,
                ),
                roots = roots,
                pages = pages,
                maxLocalId = registry.maxIssuedId,
            )
        }
        var maxId = tree.maxLocalId
        while (true) {
            val pending = snapCtx.takePending()
            if (pending.isEmpty()) break
            val merges = try {
                pending.map { future ->
                    while (!future.isDone) {
                        if (!snapCtx.isActive()) throw MobileUseException(ErrorCode.TIMEOUT, "Capture cancelled")
                        try {
                            future.get(minOf(remaining(), 25L), TimeUnit.MILLISECONDS)
                        } catch (_: TimeoutException) {
                            continue
                        }
                    }
                    future.get()
                }
            } finally {
                pending.forEach { it.cancel(false) }
            }
            maxId = MainThread.runBlocking(remaining()) {
                for (merge in merges) {
                    if (!snapCtx.isActive()) throw MobileUseException(ErrorCode.TIMEOUT, "Capture superseded")
                    merge()
                }
                snapCtx.registry.maxIssuedId
            }
        }
        val result = tree.copy(maxLocalId = maxId)
        if (!snapCtx.isActive()) throw MobileUseException(ErrorCode.TIMEOUT, "Capture expired")
        return result
    }

    private fun checkNotCancelled(cancellation: RequestCancellation) {
        if (cancellation.isCancelled) {
            throw MobileUseException(ErrorCode.TIMEOUT, "Request cancelled")
        }
    }

    private companion object {
        private const val GET_TREE = ProtocolMethods.UI_GET_TREE_METHOD
    }
}
