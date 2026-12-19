package io.github.mimichunterz.mobileuse.demo.debug

import android.content.Context
import android.graphics.Rect
import android.os.Bundle
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityNodeProvider
import android.widget.HorizontalScrollView
import android.widget.TextView

internal class AccessibleEditor(context: Context) : TextView(context) {
    init {
        text = "自定义输入"
    }

    override fun onInitializeAccessibilityNodeInfo(info: AccessibilityNodeInfo) {
        super.onInitializeAccessibilityNodeInfo(info)
        info.isEditable = true
        info.addAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_SET_TEXT)
    }

    override fun performAccessibilityAction(action: Int, arguments: Bundle?): Boolean {
        if (action != AccessibilityNodeInfo.ACTION_SET_TEXT) return super.performAccessibilityAction(action, arguments)
        text = arguments?.getCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE)
        return true
    }
}

internal class PartialSelection(context: Context) : TextView(context) {
    override fun onInitializeAccessibilityNodeInfo(info: AccessibilityNodeInfo) {
        super.onInitializeAccessibilityNodeInfo(info)
        info.isCheckable = true
        AccessibilityNodeInfo::class.java.getMethod("setChecked", Int::class.javaPrimitiveType).invoke(info, 2)
    }
}

internal class RecyclerViewTitle(context: Context) : TextView(context)

internal class HorizontalStrip(context: Context) : HorizontalScrollView(context)

internal class DeclaredScroller(context: Context) : TextView(context) {
    init {
        text = "滚动容器声明"
    }

    override fun onInitializeAccessibilityNodeInfo(info: AccessibilityNodeInfo) {
        super.onInitializeAccessibilityNodeInfo(info)
        info.isScrollable = true
    }
}

internal class DeepTreeView(context: Context) : TextView(context) {
    init {
        text = "目录（32 层）"
    }

    private val nodes = object : AccessibilityNodeProvider() {
        @Suppress("DEPRECATION")
        override fun createAccessibilityNodeInfo(virtualViewId: Int): AccessibilityNodeInfo {
            val host = this@DeepTreeView
            if (virtualViewId == HOST_VIEW_ID) {
                return AccessibilityNodeInfo.obtain(host).apply {
                    host.onInitializeAccessibilityNodeInfo(this)
                    addChild(host, 1)
                }
            }
            return AccessibilityNodeInfo.obtain(host, virtualViewId).apply {
                className = "Directory"
                isEnabled = true
                isVisibleToUser = true
                setBoundsInScreen(Rect().also { host.getGlobalVisibleRect(it) })
                if (virtualViewId == 32) {
                    text = "末级目录"
                    addAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_CLICK)
                    addChild(host, 1)
                } else {
                    addChild(host, virtualViewId + 1)
                }
            }
        }
    }

    override fun getAccessibilityNodeProvider(): AccessibilityNodeProvider = nodes
}
