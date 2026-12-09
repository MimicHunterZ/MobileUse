package io.github.mimichunterz.mobileuse.core

import android.content.Context
import android.os.Build
import android.view.Surface
import android.view.WindowManager
import io.github.mimichunterz.mobileuse.protocol.Point
import io.github.mimichunterz.mobileuse.protocol.ScreenInfo
import io.github.mimichunterz.mobileuse.protocol.ScreenUnit

public object ScreenHelper {
    @Suppress("DEPRECATION")
    public fun currentScreen(context: Context, windowOrigin: Point? = null): ScreenInfo {
        val wm = context.getSystemService(Context.WINDOW_SERVICE) as WindowManager
        val dm = context.resources.displayMetrics

        val width: Int
        val height: Int
        val rotationEnum: Int

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val bounds = wm.currentWindowMetrics.bounds
            width = bounds.width()
            height = bounds.height()
            rotationEnum = try {
                context.display?.rotation ?: Surface.ROTATION_0
            } catch (_: Throwable) {
                wm.defaultDisplay?.rotation ?: Surface.ROTATION_0
            }
        } else {
            val realMetrics = android.util.DisplayMetrics()
            wm.defaultDisplay.getRealMetrics(realMetrics)
            width = realMetrics.widthPixels
            height = realMetrics.heightPixels
            rotationEnum = wm.defaultDisplay.rotation
        }

        val rotationDegrees = when (rotationEnum) {
            Surface.ROTATION_90 -> 90
            Surface.ROTATION_180 -> 180
            Surface.ROTATION_270 -> 270
            else -> 0
        }

        return ScreenInfo(
            width = width,
            height = height,
            unit = ScreenUnit.PX,
            scale = dm.density.toDouble(),
            rotation = rotationDegrees,
            windowOrigin = windowOrigin,
        )
    }
}
