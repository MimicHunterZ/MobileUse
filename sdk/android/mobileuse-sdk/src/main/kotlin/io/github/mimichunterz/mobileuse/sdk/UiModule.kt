package io.github.mimichunterz.mobileuse.sdk

import android.graphics.Rect as AndroidRect
import io.github.mimichunterz.mobileuse.core.MainThread
import io.github.mimichunterz.mobileuse.core.MobileUseContext
import io.github.mimichunterz.mobileuse.core.MobileUseException
import io.github.mimichunterz.mobileuse.core.MobileUseModule
import io.github.mimichunterz.mobileuse.core.RequestCancellation
import io.github.mimichunterz.mobileuse.core.ScreenHelper
import io.github.mimichunterz.mobileuse.core.SnapshotContext
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.JsonObject
import io.github.mimichunterz.mobileuse.protocol.JsonValue
import io.github.mimichunterz.mobileuse.protocol.ProtocolMethods
import io.github.mimichunterz.mobileuse.protocol.UiGetTreeParams
import io.github.mimichunterz.mobileuse.protocol.UiGetTreeResult

/** Discovered through `META-INF/services`; ServiceLoader needs the no-arg constructor. */
internal class UiModule : MobileUseModule {
    override val name: String = "ui"
    override val version: Int = 1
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
            GET_TREE -> handleGetTree(UiGetTreeParams.fromJson(JsonObject(params)), cancellation)
            else -> throw MobileUseException(ErrorCode.UNSUPPORTED, "Unsupported ui method: $method")
        }
    }

    private fun handleGetTree(
        params: UiGetTreeParams,
        cancellation: RequestCancellation,
    ): JsonValue {
        checkNotCancelled(cancellation)
        return MainThread.runBlocking(timeoutMs = 2_000L) { abandoned ->
            checkNotCancelled(cancellation)
            if (!ctx.foregroundTracker.isForeground) {
                throw MobileUseException(
                    ErrorCode.APP_NOT_FOREGROUND,
                    "Target app is currently in the background",
                )
            }

            val includeHidden = params.includeHidden ?: true
            val screen = ScreenHelper.currentScreen(ctx.application)
            val screenRect = AndroidRect(0, 0, screen.width, screen.height)
            val registry = ctx.registry
            registry.beginSnapshot()
            val snapCtx = SnapshotContext(registry, includeHidden, cancellation, abandoned)
            val windowRoots = WindowRoots.activeWindowRoots(ctx.foregroundTracker)
            if (windowRoots.isEmpty()) {
                throw MobileUseException(
                    ErrorCode.APP_NOT_FOREGROUND,
                    "No active attached windows found for app",
                )
            }

            // Determine the topmost modal window index so lower windows short-circuit as blocked
            val topModalIndex = windowRoots.indexOfLast { idxView ->
                WindowRoots.isModalWindow(idxView)
            }
            val topModalInfo: Pair<Int, String>? = if (topModalIndex > 0) {
                val modalRoot = windowRoots[topModalIndex]
                registry.idFor(modalRoot) to ViewProvider.resolveSimpleName(modalRoot.javaClass)
            } else {
                null
            }

            val roots = windowRoots.mapIndexed { index, windowRoot ->
                val blocker = if (topModalInfo != null && index < topModalIndex) topModalInfo else null
                viewProvider.snapshotWindow(windowRoot, snapCtx, screenRect, modalBlocker = blocker)
            }
            checkNotCancelled(cancellation)
            val pages = PageCollector.collect(ctx.foregroundTracker, registry)
            checkNotCancelled(cancellation)
            UiGetTreeResult(
                screen = screen,
                roots = roots,
                pages = pages,
                maxLocalId = registry.maxIssuedId,
            )
        }.toJson()
    }

    private fun checkNotCancelled(cancellation: RequestCancellation) {
        if (cancellation.isCancelled) {
            throw MobileUseException(ErrorCode.TIMEOUT, "Request cancelled")
        }
    }

    private companion object {
        private val GET_TREE = ProtocolMethods.UI_GET_TREE.substringAfter('.')
    }
}
