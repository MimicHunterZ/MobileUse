package io.github.mimichunterz.mobileuse.sdk

import android.graphics.Rect
import android.os.Build
import android.view.Display
import android.view.View
import android.view.WindowInsets
import android.view.WindowManager
import io.github.mimichunterz.mobileuse.core.MobileUseContext
import io.github.mimichunterz.mobileuse.core.MobileUseException
import io.github.mimichunterz.mobileuse.core.ScreenHelper
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.UiPrepareTapParams
import io.github.mimichunterz.mobileuse.protocol.UiPrepareTapResult

internal object ViewTap {
    // TODO(#57): 复用对象和窗口校验，向 LiveResolver 返回实时几何，由 mused 统一选点。
    fun prepare(ctx: MobileUseContext, request: UiPrepareTapParams): UiPrepareTapResult {
        if (!ctx.foregroundTracker.isForeground) {
            throw MobileUseException(ErrorCode.APP_NOT_FOREGROUND, "App is in the background")
        }
        val target = ctx.registry.resolve(request.localId)
            ?: throw MobileUseException(ErrorCode.NOT_FOUND, "Target no longer exists")
        if (target !is View) {
            throw MobileUseException(ErrorCode.UNSUPPORTED, "Target has no native View tap binding")
        }
        val hierarchy = generateSequence<View>(target) { it.parent as? View }.toList().asReversed()
        if (hierarchy.any { view -> ctx.providers.any { it.claims(view) } }) {
            throw MobileUseException(ErrorCode.UNSUPPORTED, "Tap requires framework-specific location")
        }
        val root = target.rootView
        val windows = WindowRoots.activeWindowRoots(ctx.foregroundTracker)
            .filter { it.display?.displayId == root.display?.displayId }
        val index = windows.indexOfFirst { it === root }
        if (!target.isAttachedToWindow || root !== ctx.registry.resolve(request.rootId) || index < 0) {
            throw MobileUseException(ErrorCode.NOT_FOUND, "View left its captured window")
        }
        if (root.display?.displayId != Display.DEFAULT_DISPLAY || !target.isLaidOut || target.isLayoutRequested) {
            throw MobileUseException(ErrorCode.UNSUPPORTED, "View requires the default display and a stable layout")
        }
        if (!WindowRoots.touchable(root)) {
            throw MobileUseException(ErrorCode.NOT_HITTABLE, "Target window has FLAG_NOT_TOUCHABLE")
        }
        if (!target.isShown) {
            throw MobileUseException(ErrorCode.UNSUPPORTED, "View is hidden")
        }
        val screen = ScreenHelper.currentScreen(root.context)
        val above = windows.drop(index + 1).filter(WindowRoots::touchable)
        val flags = (root.layoutParams as? WindowManager.LayoutParams)?.flags
            ?: throw MobileUseException(ErrorCode.UNSUPPORTED, "Window flags unavailable")
        val nonFocusable = flags and WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE != 0
        val hasOwner = root.hasWindowFocus() || above.any { it.hasWindowFocus() } ||
            (nonFocusable && windows.any { it.hasWindowFocus() })
        if (!hasOwner) {
            throw MobileUseException(ErrorCode.UNSUPPORTED, "Cannot establish touch window ownership")
        }
        val bounds = Rect(0, 0, screen.width, screen.height)
        val viewport = viewport(root, bounds, request.imeRegions == null)
        val keyboard = request.imeRegions.orEmpty().map {
            Rect(it.x.toInt(), it.y.toInt(), (it.x + it.width).toInt(), (it.y + it.height).toInt())
        }
        val point = TapArea(bounds).select(hierarchy, viewport, above, keyboard)
        return UiPrepareTapResult(request.captureId, request.localId, screen, point)
    }

    private fun viewport(root: View, bounds: Rect, includeIme: Boolean): Rect {
        val viewport = Rect()
        root.getWindowVisibleDisplayFrame(viewport)
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return viewport
        val types = WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or
            (if (includeIme) WindowInsets.Type.ime() else 0)
        val insets = root.rootWindowInsets?.getInsets(types) ?: return viewport
        val safe = Rect(insets.left, insets.top, bounds.right - insets.right, bounds.bottom - insets.bottom)
        if (!includeIme) return safe
        if (!viewport.intersect(safe)) viewport.setEmpty()
        return viewport
    }
}
