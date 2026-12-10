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
import io.github.mimichunterz.mobileuse.protocol.JsonString
import io.github.mimichunterz.mobileuse.protocol.JsonValue
import io.github.mimichunterz.mobileuse.protocol.ProtocolMethods
import io.github.mimichunterz.mobileuse.protocol.RawNode
import io.github.mimichunterz.mobileuse.protocol.UiGetTreeParams
import io.github.mimichunterz.mobileuse.protocol.UiGetTreeResult

internal class UiModule(
    private val viewProvider: ViewProvider,
) : MobileUseModule {
    override val name: String = "ui"
    override val version: Int = 1
    override val methods: List<String> = listOf(GET_TREE)

    private lateinit var ctx: MobileUseContext

    override fun onAttach(context: MobileUseContext) {
        this.ctx = context
    }

    override fun handle(
        method: String,
        params: Map<String, JsonValue>,
        cancellation: RequestCancellation,
    ): JsonValue {
        return when (method) {
            GET_TREE -> handleGetTree(UiGetTreeParams.fromJson(JsonObject(params)))
            else -> throw MobileUseException(ErrorCode.UNSUPPORTED, "Unsupported ui method: $method")
        }
    }

    private fun handleGetTree(params: UiGetTreeParams): JsonValue {
        return MainThread.runBlocking(timeoutMs = 3_000L) {
            if (!ctx.foregroundTracker.isForeground) {
                throw MobileUseException(
                    ErrorCode.APP_NOT_FOREGROUND,
                    "Target app is currently in the background",
                )
            }

            val includeHidden = params.includeHidden ?: true
            val screen = ScreenHelper.currentScreen(ctx.application)
            val screenRect = AndroidRect(0, 0, screen.width, screen.height)
            val snapCtx = SnapshotContext(
                registry = ctx.registry,
                includeHidden = includeHidden,
                budgetMs = 150L,
            )

            val rootId = params.rootId
            val roots: List<RawNode> = if (rootId != null) {
                val targetView = ctx.registry.resolveView(rootId)
                if (targetView == null || !targetView.isAttachedToWindow) {
                    throw MobileUseException(
                        ErrorCode.NOT_FOUND,
                        "Node @$rootId does not exist or is detached",
                        mapOf("kind" to JsonString("node"), "ref" to JsonString("@$rootId")),
                    )
                }
                listOf(viewProvider.snapshotWindow(targetView, snapCtx, screenRect, modalBlocker = null))
            } else {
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
                    ctx.registry.idForView(modalRoot) to ViewProvider.resolveSimpleName(modalRoot.javaClass)
                } else {
                    null
                }

                windowRoots.mapIndexed { index, windowRoot ->
                    val blocker = if (topModalInfo != null && index < topModalIndex) topModalInfo else null
                    viewProvider.snapshotWindow(windowRoot, snapCtx, screenRect, modalBlocker = blocker)
                }
            }

            UiGetTreeResult(
                screen = screen,
                roots = roots,
                truncated = if (snapCtx.truncated) true else null,
            ).toJson()
        }
    }

    private companion object {
        private val GET_TREE = ProtocolMethods.UI_GET_TREE.substringAfter('.')
    }
}
