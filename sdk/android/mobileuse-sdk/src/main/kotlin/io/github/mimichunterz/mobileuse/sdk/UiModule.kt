package io.github.mimichunterz.mobileuse.sdk

import android.app.Activity
import android.graphics.Rect as AndroidRect
import android.view.View
import io.github.mimichunterz.mobileuse.core.MainThread
import io.github.mimichunterz.mobileuse.core.MobileUseContext
import io.github.mimichunterz.mobileuse.core.MobileUseException
import io.github.mimichunterz.mobileuse.core.MobileUseModule
import io.github.mimichunterz.mobileuse.core.NodeHandle
import io.github.mimichunterz.mobileuse.core.NodeRegistry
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
            GET_TREE -> handleGetTree(UiGetTreeParams.fromJson(JsonObject(params)), cancellation)
            else -> throw MobileUseException(ErrorCode.UNSUPPORTED, "Unsupported ui method: $method")
        }
    }

    private fun handleGetTree(
        params: UiGetTreeParams,
        cancellation: RequestCancellation,
    ): JsonValue {
        checkNotCancelled(cancellation)
        return MainThread.runBlocking(timeoutMs = 3_000L) {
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
            // Created right before traversal so window lookup (cold reflection) does not eat the budget
            val newSnapshotContext = {
                SnapshotContext(
                    registry = ctx.registry,
                    includeHidden = includeHidden,
                    budgetMs = 150L,
                    cancellation = cancellation,
                )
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
                val resolved = registry.resolve(rootId) ?: throw nodeNotFound(rootId)
                when {
                    resolved is View -> {
                        val (createdCtx, nodes) = snapshotResolvedView(
                            targetView = resolved,
                            rootId = rootId,
                            screenRect = screenRect,
                            registry = registry,
                            newSnapshotContext = newSnapshotContext,
                        )
                        snapCtx = createdCtx
                        nodes
                    }
                    resolved is NodeHandle -> {
                        val target = resolved.target
                        if ((resolved is A11yVirtualNodeHandle && target == null) ||
                            (target is View && !target.isAttachedToWindow)
                        ) {
                            throw nodeNotFound(rootId)
                        }
                        snapCtx = newSnapshotContext()
                        listOf(resolved.describe())
                    }
                    resolved is Activity -> {
                        val decorView = resolved.window?.decorView
                        if (decorView == null || !decorView.isAttachedToWindow) {
                            throw nodeNotFound(rootId)
                        }
                        val (createdCtx, nodes) = snapshotResolvedView(
                            targetView = decorView,
                            rootId = rootId,
                            screenRect = screenRect,
                            registry = registry,
                            newSnapshotContext = newSnapshotContext,
                        )
                        snapCtx = createdCtx
                        nodes
                    }
                    isAndroidXFragment(resolved) -> {
                        val isAdded = invokeNoArg(resolved, "isAdded") as? Boolean ?: false
                        val fragmentView = if (isAdded) invokeNoArg(resolved, "getView") as? View else null
                        if (!isAdded || fragmentView == null || !fragmentView.isAttachedToWindow) {
                            throw nodeNotFound(rootId)
                        }
                        val (createdCtx, nodes) = snapshotResolvedView(
                            targetView = fragmentView,
                            rootId = rootId,
                            screenRect = screenRect,
                            registry = registry,
                            newSnapshotContext = newSnapshotContext,
                        )
                        snapCtx = createdCtx
                        nodes
                    }
                    else -> {
                        snapCtx = newSnapshotContext()
                        listOf(viewProvider.snapshotVirtualTarget(resolved, screenRect, snapCtx))
                    }
                }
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

            checkNotCancelled(cancellation)

            val pages = if (rootId == null) {
                PageCollector.collect(ctx.foregroundTracker, registry)
            } else {
                null
            }

            checkNotCancelled(cancellation)

            UiGetTreeResult(
                screen = screen,
                roots = roots,
                pages = pages,
                truncated = if (snapCtx.truncated) true else null,
            ).toJson()
        }
    }

    private fun snapshotResolvedView(
        targetView: View,
        rootId: Int,
        screenRect: AndroidRect,
        registry: NodeRegistry,
        newSnapshotContext: () -> SnapshotContext,
    ): Pair<SnapshotContext, List<RawNode>> {
        if (!targetView.isAttachedToWindow) {
            throw nodeNotFound(rootId)
        }
        val delegate = ctx.providers.firstOrNull { it.claims(targetView) }
        if (delegate != null) {
            val snapCtx = newSnapshotContext()
            val node = delegate.snapshot(targetView, snapCtx) ?: throw nodeNotFound(rootId)
            return snapCtx to listOf(node)
        }
        val modalBlocker = resolveModalBlockerFor(targetView, registry)
        val snapCtx = newSnapshotContext()
        val node = viewProvider.snapshotSubtree(targetView, snapCtx, screenRect, modalBlocker)
        return snapCtx to listOf(node)
    }

    private fun resolveModalBlockerFor(
        targetView: View,
        registry: NodeRegistry,
    ): Pair<Int, String>? {
        val windowRoots = WindowRoots.activeWindowRoots(ctx.foregroundTracker)
        val topModalIndex = windowRoots.indexOfLast { WindowRoots.isModalWindow(it) }
        if (topModalIndex <= 0) return null
        val targetRoot = targetView.rootView
        val targetIndex = windowRoots.indexOfFirst { it === targetRoot }
        if (targetIndex < 0 || targetIndex >= topModalIndex) return null
        val modalRoot = windowRoots[topModalIndex]
        return registry.idFor(modalRoot) to ViewProvider.resolveSimpleName(modalRoot.javaClass)
    }

    private fun checkNotCancelled(cancellation: RequestCancellation) {
        if (cancellation.isCancelled) {
            throw MobileUseException(ErrorCode.TIMEOUT, "Request cancelled")
        }
    }

    private fun nodeNotFound(rootId: Int): MobileUseException = MobileUseException(
        ErrorCode.NOT_FOUND,
        "Node $rootId does not exist in the current snapshot or is detached",
        mapOf("kind" to JsonString("node"), "localId" to JsonNumber.of(rootId)),
    )

    private companion object {
        private val GET_TREE = ProtocolMethods.UI_GET_TREE.substringAfter('.')

        private fun isAndroidXFragment(target: Any): Boolean {
            var current: Class<*>? = target.javaClass
            while (current != null) {
                if (current.name == "androidx.fragment.app.Fragment") return true
                current = current.superclass
            }
            return false
        }

        private fun invokeNoArg(target: Any, methodName: String): Any? {
            return try {
                target.javaClass.getMethod(methodName).invoke(target)
            } catch (_: Throwable) {
                null
            }
        }
    }
}
