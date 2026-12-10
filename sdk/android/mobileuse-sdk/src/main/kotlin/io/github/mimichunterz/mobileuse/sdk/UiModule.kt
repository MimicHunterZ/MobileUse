package io.github.mimichunterz.mobileuse.sdk

import android.graphics.Rect as AndroidRect
import android.view.View
import io.github.mimichunterz.mobileuse.core.MainThread
import io.github.mimichunterz.mobileuse.core.MobileUseContext
import io.github.mimichunterz.mobileuse.core.MobileUseException
import io.github.mimichunterz.mobileuse.core.MobileUseModule
import io.github.mimichunterz.mobileuse.core.RequestCancellation
import io.github.mimichunterz.mobileuse.core.ScreenHelper
import io.github.mimichunterz.mobileuse.core.SnapshotContext
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.JsonNumber
import io.github.mimichunterz.mobileuse.protocol.JsonObject
import io.github.mimichunterz.mobileuse.protocol.JsonString
import io.github.mimichunterz.mobileuse.protocol.JsonValue
import io.github.mimichunterz.mobileuse.protocol.ProtocolMethods
import io.github.mimichunterz.mobileuse.protocol.RawNode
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
            // Created right before traversal so window lookup (cold reflection) does not eat the budget
            val newSnapshotContext = {
                SnapshotContext(registry = ctx.registry, includeHidden = includeHidden, budgetMs = 150L)
            }
            lateinit var snapCtx: SnapshotContext

            val rootId = params.rootId
            val registry = ctx.registry
            if (rootId != null && !registry.hasSnapshot) {
                throw MobileUseException(
                    ErrorCode.STALE_REF,
                    "No snapshot yet; run a full tree first",
                    mapOf("localId" to JsonNumber.of(rootId)),
                )
            }
            if (rootId == null && params.keepRefs != true) {
                registry.beginSnapshot()
            }
            val roots: List<RawNode> = if (rootId != null) {
                val targetView = registry.resolve(rootId) as? View
                if (targetView == null || !targetView.isAttachedToWindow) {
                    throw MobileUseException(
                        ErrorCode.NOT_FOUND,
                        "Node $rootId does not exist in the current snapshot or is detached",
                        mapOf("kind" to JsonString("node"), "localId" to JsonNumber.of(rootId)),
                    )
                }
                snapCtx = newSnapshotContext()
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
                    registry.idFor(modalRoot) to ViewProvider.resolveSimpleName(modalRoot.javaClass)
                } else {
                    null
                }

                snapCtx = newSnapshotContext()
                windowRoots.mapIndexed { index, windowRoot ->
                    val blocker = if (topModalInfo != null && index < topModalIndex) topModalInfo else null
                    viewProvider.snapshotWindow(windowRoot, snapCtx, screenRect, modalBlocker = blocker)
                }
            }

            val pages = if (rootId == null) {
                PageCollector.collect(ctx.foregroundTracker, registry)
            } else {
                null
            }

            UiGetTreeResult(
                screen = screen,
                roots = roots,
                pages = pages,
                truncated = if (snapCtx.truncated) true else null,
            ).toJson()
        }
    }

    private companion object {
        private val GET_TREE = ProtocolMethods.UI_GET_TREE.substringAfter('.')
    }
}
