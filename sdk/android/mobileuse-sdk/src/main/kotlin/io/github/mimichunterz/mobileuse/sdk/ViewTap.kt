package io.github.mimichunterz.mobileuse.sdk

import android.graphics.Rect
import android.view.Display
import android.view.View
import io.github.mimichunterz.mobileuse.core.MobileUseContext
import io.github.mimichunterz.mobileuse.core.MobileUseException
import io.github.mimichunterz.mobileuse.core.ScreenHelper
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.Point
import io.github.mimichunterz.mobileuse.protocol.UiPrepareTapParams
import io.github.mimichunterz.mobileuse.protocol.UiPrepareTapResult

internal object ViewTap {
    fun prepare(ctx: MobileUseContext, request: UiPrepareTapParams): UiPrepareTapResult {
        if (!ctx.foregroundTracker.isForeground) {
            throw MobileUseException(ErrorCode.APP_NOT_FOREGROUND, "App is in the background")
        }
        val target = ctx.registry.resolve(request.localId)
            ?: throw MobileUseException(ErrorCode.NOT_FOUND, "Target no longer exists")
        if (target !is View) {
            throw MobileUseException(ErrorCode.UNSUPPORTED, "Target has no native View tap binding")
        }
        val hierarchy = generateSequence<View>(target) { it.parent as? View }
        if (hierarchy.any { view -> ctx.providers.any { it.claims(view) } }) {
            throw MobileUseException(ErrorCode.UNSUPPORTED, "Tap requires framework-specific location")
        }
        val root = target.rootView
        if (!target.isAttachedToWindow || root !== ctx.registry.resolve(request.rootId) ||
            WindowRoots.activeWindowRoots(ctx.foregroundTracker).none { it === root }
        ) {
            throw MobileUseException(ErrorCode.NOT_FOUND, "View left its captured window")
        }
        if (!root.hasWindowFocus() || !WindowRoots.touchable(root) ||
            root.display?.displayId != Display.DEFAULT_DISPLAY
        ) {
            throw MobileUseException(ErrorCode.UNSUPPORTED, "Target window is not the active touch window")
        }
        if (!target.isShown || !target.isEnabled || !target.isLaidOut || target.isLayoutRequested) {
            throw MobileUseException(ErrorCode.UNSUPPORTED, "View is hidden, disabled or awaiting layout")
        }
        val screen = ScreenHelper.currentScreen(root.context)
        val visible = Rect()
        if (!target.getGlobalVisibleRect(visible)) {
            throw MobileUseException(ErrorCode.OFFSCREEN, "View is outside its visible viewport")
        }
        val origin = IntArray(2)
        root.getLocationOnScreen(origin)
        visible.offset(origin[0], origin[1])
        val frame = Rect()
        root.getWindowVisibleDisplayFrame(frame)
        if (!visible.intersect(0, 0, screen.width, screen.height) || !visible.intersect(frame)) {
            throw MobileUseException(ErrorCode.OFFSCREEN, "View is outside the visible window")
        }
        val point = Point(visible.centerX().toDouble(), visible.centerY().toDouble())
        return UiPrepareTapResult(request.captureId, request.localId, screen, point)
    }
}
