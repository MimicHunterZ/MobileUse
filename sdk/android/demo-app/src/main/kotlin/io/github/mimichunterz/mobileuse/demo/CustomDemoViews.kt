package io.github.mimichunterz.mobileuse.demo

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.view.View

/** Virtual child item drawn inside [CustomBadgeView], not an Android View. */
data class BadgeTag(
    val id: String,
    val label: String,
)

/** Custom self-drawn View (does not extend TextView) for validating NodeAdapter + children. */
open class CustomBadgeView(
    context: Context,
    val badgeTitle: String,
    val tags: List<BadgeTag>,
) : View(context) {
    private val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.parseColor("#EEF2FF") }
    private val textPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#1E3A8A")
        textSize = 14f * resources.displayMetrics.density
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val h = (44 * resources.displayMetrics.density).toInt()
        setMeasuredDimension(getDefaultSize(suggestedMinimumWidth, widthMeasureSpec), h)
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        canvas.drawRect(0f, 0f, width.toFloat(), height.toFloat(), bgPaint)
        val summary = "$badgeTitle [${tags.joinToString(", ") { it.label }}]"
        canvas.drawText(summary, 16f, height * 0.65f, textPaint)
    }
}

/** Subclass with NO adapter registered: verifies superclass adapter fallback. */
class VipBadgeView(
    context: Context,
    badgeTitle: String,
    tags: List<BadgeTag>,
) : CustomBadgeView(context, badgeTitle, tags)

/** Virtual widget node inside [MockCanvasHostView], simulating an embedded UI framework. */
data class MockCanvasWidget(
    val widgetType: String,
    val text: String,
    val clickable: Boolean = false,
    val testTag: String? = null,
)

/**
 * Simulates an embedded non-View UI framework host (like Compose / Flutter / WebView)
 * claimed and snapshotted by an external [io.github.mimichunterz.mobileuse.core.NodeProvider].
 */
class MockCanvasHostView(
    context: Context,
    val widgets: List<MockCanvasWidget>,
) : View(context) {
    private val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.parseColor("#ECFDF5") }
    private val textPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#065F46")
        textSize = 14f * resources.displayMetrics.density
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val h = (44 * resources.displayMetrics.density).toInt()
        setMeasuredDimension(getDefaultSize(suggestedMinimumWidth, widthMeasureSpec), h)
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        canvas.drawRect(0f, 0f, width.toFloat(), height.toFloat(), bgPaint)
        canvas.drawText("MockCanvas (${widgets.size} widgets)", 16f, height * 0.65f, textPaint)
    }
}
