package io.github.mimichunterz.mobileuse.demo

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityNodeProvider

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

/**
 * Self-drawn chart View that registers NO MobileUse NodeAdapter or NodeProvider — it only
 * implements standard Android [AccessibilityNodeProvider] to verify zero-config a11y discovery.
 */
class AccessibleChartView(
    context: Context,
    private val bars: List<Pair<String, Int>>,
) : View(context) {
    private val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.parseColor("#FEF3C7") }
    private val textPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#92400E")
        textSize = 14f * resources.displayMetrics.density
    }

    private val a11yProvider = object : AccessibilityNodeProvider() {
        override fun createAccessibilityNodeInfo(virtualViewId: Int): AccessibilityNodeInfo? {
            if (virtualViewId == HOST_VIEW_ID) {
                val info = AccessibilityNodeInfo.obtain(this@AccessibleChartView)
                onInitializeAccessibilityNodeInfo(info)
                for (i in bars.indices) {
                    info.addChild(this@AccessibleChartView, i + 1)
                }
                return info
            }
            val index = virtualViewId - 1
            if (index !in bars.indices) return null
            val (name, percent) = bars[index]
            val loc = IntArray(2)
            getLocationOnScreen(loc)
            val barWidth = if (bars.isNotEmpty()) width / bars.size else width
            val screenRect = Rect(
                loc[0] + index * barWidth,
                loc[1],
                loc[0] + (index + 1) * barWidth,
                loc[1] + height,
            )
            return AccessibilityNodeInfo.obtain(this@AccessibleChartView, virtualViewId).apply {
                className = "ChartBar"
                text = name
                isEnabled = true
                isVisibleToUser = true
                isClickable = true
                rangeInfo = AccessibilityNodeInfo.RangeInfo.obtain(
                    AccessibilityNodeInfo.RangeInfo.RANGE_TYPE_INT,
                    0f,
                    100f,
                    percent.toFloat(),
                )
                setBoundsInScreen(screenRect)
            }
        }
    }

    override fun getAccessibilityNodeProvider(): AccessibilityNodeProvider = a11yProvider

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val h = (44 * resources.displayMetrics.density).toInt()
        setMeasuredDimension(getDefaultSize(suggestedMinimumWidth, widthMeasureSpec), h)
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        canvas.drawRect(0f, 0f, width.toFloat(), height.toFloat(), bgPaint)
        val summary = bars.joinToString(" | ") { "${it.first}:${it.second}%" }
        canvas.drawText(summary, 16f, height * 0.65f, textPaint)
    }
}
