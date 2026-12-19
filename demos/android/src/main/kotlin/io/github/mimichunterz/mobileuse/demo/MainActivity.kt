package io.github.mimichunterz.mobileuse.demo

import android.app.Activity
import android.app.AlertDialog
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.View
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.SeekBar
import android.widget.TextView

class MainActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        if (intent.getBooleanExtra("unfocused", false)) {
            window.addFlags(android.view.WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE)
        }
        if (intent.getBooleanExtra("geometry", false)) {
            val group = FrameLayout(this).apply {
                pivotX = 0f
                scaleX = 0.5f
                addView(TextView(context).apply { text = "覆盖目标"; isClickable = true }, 240, 90)
                addView(FrameLayout(context).apply {
                    addView(View(context).apply { alpha = 0f; isClickable = true }, 240, 90)
                }, 240, 90)
                addView(View(context).apply { isFocusable = true }, 240, 90)
            }
            setContentView(LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                addView(group, 240, 90)
                for (name in listOf("图表甲", "图表乙")) {
                    addView(AccessibleChartView(context, listOf(name to 50)))
                }
            })
            return
        }

        val dp = resources.displayMetrics.density
        val pad = (16 * dp).toInt()

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, pad, pad, pad)
        }

        // 0. Icon button: testId from resource id + label from contentDescription, no text
        root.addView(
            ImageButton(this).apply {
                id = R.id.back_btn
                contentDescription = "返回"
                setImageResource(android.R.drawable.ic_media_previous)
            },
        )

        // 1. EditText with testId + hint + value
        val userInput = EditText(this).apply {
            id = R.id.input_user
            hint = "用户名"
            setText("alice")
        }
        root.addView(userInput)

        // 1b. contentDescription equal to the text: label must be omitted
        root.addView(
            TextView(this).apply {
                text = "帮助"
                contentDescription = "帮助"
            },
        )

        // 2. Clickable LinearLayout wrapping TextView (verifies no single-text hoisting)
        val loginRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            isClickable = true
            setPadding(0, pad / 2, 0, pad / 2)
            setOnClickListener {
                title = "已点击登录"
            }
            addView(
                TextView(this@MainActivity).apply {
                    text = "登录"
                    textSize = 18f
                },
            )
        }
        root.addView(loginRow)

        // 3. Disabled button
        root.addView(
            Button(this).apply {
                text = "获取验证码"
                isEnabled = false
            },
        )

        // 4. Checked checkbox
        root.addView(
            CheckBox(this).apply {
                text = "记住登录"
                isChecked = true
            },
        )

        // 5. Special YAML characters text
        root.addView(
            TextView(this).apply {
                text = "价格: \"¥99\" #promo\n限时特惠 🚀"
            },
        )

        // 6. Hidden node
        root.addView(
            TextView(this).apply {
                text = "隐藏文案"
                visibility = View.GONE
            },
        )

        // 7. 6-level pure FrameLayout wrapper around a button (verifies layout folding)
        var nested: View = Button(this).apply {
            text = "深层确认"
            setOnClickListener { title = "深层已点击" }
        }
        repeat(6) {
            val wrapper = FrameLayout(this)
            wrapper.addView(nested)
            nested = wrapper
        }
        root.addView(nested)

        // 8. Dialog trigger button
        val showModalDialog = {
            AlertDialog.Builder(this@MainActivity)
                .setTitle("确认操作")
                .setMessage("底层页面应显示为被遮挡")
                .setPositiveButton("确定", null)
                .setNegativeButton("取消", null)
                .show()
        }
        root.addView(
            Button(this).apply {
                text = "打开弹窗"
                setOnClickListener { showModalDialog() }
            },
        )

        // 8b. Custom self-drawn View subclass (verifies NodeAdapter superclass fallback + virtual children)
        root.addView(
            VipBadgeView(
                context = this,
                badgeTitle = "会员专属",
                tags = listOf(
                    BadgeTag("tag_vip", "VIP"),
                    BadgeTag("tag_discount", "9折"),
                ),
            ),
        )

        // 8c. Mock embedded framework host (verifies external NodeProvider via ServiceLoader)
        root.addView(
            MockCanvasHostView(
                context = this,
                widgets = listOf(
                    MockCanvasWidget("Title", "自研引擎面板"),
                    MockCanvasWidget("Button", "立即体验", clickable = true, testTag = "canvas_cta"),
                ),
            ),
        )

        // 8d. Standard SeekBar (verifies built-in ProgressBar/SeekBar value extraction)
        root.addView(
            SeekBar(this).apply {
                max = 100
                progress = 65
                contentDescription = "音量"
            },
        )

        // 8e. Zero-config self-drawn View with AccessibilityNodeProvider (no NodeAdapter registered)
        root.addView(
            AccessibleChartView(
                context = this,
                bars = listOf("Q1营收" to 40, "Q2营收" to 85),
            ),
        )

        // 9. Scrollable list with many items to trigger offscreen (+N below)
        val scrollList = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
        }
        for (i in 1..20) {
            scrollList.addView(
                TextView(this).apply {
                    text = "列表项 #$i"
                    setPadding(0, pad, 0, pad)
                },
            )
        }
        val scrollView = ScrollView(this).apply {
            addView(scrollList)
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                0,
                1f,
            )
        }
        root.addView(scrollView)

        setContentView(root)
        if (intent.getBooleanExtra("show_dialog", false)) {
            Handler(Looper.getMainLooper()).post { showModalDialog() }
        }
    }
}
