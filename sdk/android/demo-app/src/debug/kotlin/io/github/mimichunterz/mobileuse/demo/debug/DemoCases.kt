package io.github.mimichunterz.mobileuse.demo.debug

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.graphics.Typeface
import android.os.Bundle
import android.util.Log
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.Button as NativeButton
import android.widget.CheckBox
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.SeekBar
import android.widget.Switch as NativeSwitch
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.Button
import androidx.compose.material.Checkbox
import androidx.compose.material.DropdownMenu
import androidx.compose.material.DropdownMenuItem
import androidx.compose.material.MaterialTheme
import androidx.compose.material.Switch
import androidx.compose.material.Text
import androidx.compose.material.TextField
import androidx.compose.runtime.Composable
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import io.github.mimichunterz.mobileuse.demo.AccessibleChartView
import io.github.mimichunterz.mobileuse.demo.BadgeTag
import io.github.mimichunterz.mobileuse.demo.MockCanvasHostView
import io.github.mimichunterz.mobileuse.demo.MockCanvasWidget
import io.github.mimichunterz.mobileuse.demo.VipBadgeView

internal data class DemoCase(val id: String, val title: String, val group: String, val expected: String)

internal object DemoCases {
    val core = listOf(
        DemoCase("A01", "纯原生 View 页面", "基础结构", "原生 View、文本与常见控件均有独立节点。"),
        DemoCase("A02", "纯 Compose 页面", "基础结构", "Compose 语义节点包含角色、文本、动作与 testTag。"),
        DemoCase("A03", "原生 ViewGroup 承载 ComposeView", "混合嵌套", "Compose 子树挂在原生容器节点下。"),
        DemoCase("A04", "Compose AndroidView 文本", "混合嵌套", "原生 TextView 作为 Compose interop 子节点出现。"),
        DemoCase("A05", "Compose AndroidView 按钮", "混合嵌套", "原生 Button 的 click 动作和父子关系可见。"),
        DemoCase("A06", "View → Compose → AndroidView", "混合嵌套", "两次框架边界切换后仍保持正确归属。"),
        DemoCase("A07", "View → Compose → View → Compose", "混合嵌套", "交替嵌套三层，节点不丢失、不重复。"),
        DemoCase("A08", "同一容器内多个 ComposeView", "混合嵌套", "两个 Compose 挂载点分别拥有自己的子树。"),
        DemoCase("A09", "Compose 内多个 AndroidView", "混合嵌套", "多个原生 interop 节点按位置唯一匹配。"),
        DemoCase("A10", "原生 View 与 Compose 同级", "混合嵌套", "同级节点顺序、bounds 与语义可区分。"),
        DemoCase("A11", "原生 View 覆盖 Compose", "遮挡与可见性", "被原生可点击层遮挡的 Compose 节点标记 blocked。"),
        DemoCase("A12", "Compose 覆盖原生 View", "遮挡与可见性", "被 Compose 可点击层覆盖的原生节点可识别遮挡。"),
        DemoCase("A13", "深层容器包裹混合节点", "混合嵌套", "布局容器可折叠，交界处节点路径完整。"),
        DemoCase("A14", "动态添加与移除节点", "动态状态", "状态切换后节点新增或消失，旧节点句柄失效。"),
        DemoCase("A15", "动态更新文本", "动态状态", "更新计数后再次采集得到最新文本。"),
        DemoCase("A16", "Compose 语义状态切换", "动态状态", "启用、选中、勾选等状态随交互更新。"),
        DemoCase("A17", "原生控件状态", "节点语义", "disabled、checked 和输入值按控件状态输出。"),
        DemoCase("A18", "文本、描述与输入值", "节点语义", "text、label、hint、value 分离且不重复。"),
        DemoCase("A19", "Compose testTag 与原生资源 ID", "节点语义", "Compose testTag 与 Android resource ID 可定位。"),
        DemoCase("A20", "自绘 View 与虚拟子节点", "节点语义", "AccessibilityNodeProvider 的图表虚拟子节点可见。"),
        DemoCase("A21", "合并与未合并语义", "节点语义", "合并语义和独立子节点的差异清晰可观察。"),
        DemoCase("A22", "原生 ScrollView", "滚动与坐标", "滚动位置、屏幕外节点及可见子项数量可观察。"),
        DemoCase("A23", "Compose LazyColumn", "滚动与坐标", "懒加载列表显示已构建子项及滚动变化。"),
        DemoCase("A24", "View 与 Compose 交错滚动", "滚动与坐标", "混合滚动后各框架节点坐标同步更新。"),
        DemoCase("A25", "部分裁剪", "滚动与坐标", "节点 bounds 与父容器裁剪范围分别正确。"),
        DemoCase("A26", "完全移出屏幕", "滚动与坐标", "离屏方向标记正确，滚回后恢复可见。"),
        DemoCase("A27", "GONE、INVISIBLE 与透明度", "滚动与坐标", "三种不可见情况按各自规则呈现。"),
        DemoCase("A28", "缩放与旋转坐标", "滚动与坐标", "变换后的节点屏幕坐标和可见区域正确。"),
        DemoCase("A29", "重叠兄弟节点", "遮挡与可见性", "绘制顺序、命中目标与被挡节点状态可观察。"),
        DemoCase("A30", "原生 Dialog", "窗口与生命周期", "弹窗打开时底层按钮无响应，关闭后恢复响应。"),
        DemoCase("A31", "Compose Dialog 与 Popup", "窗口与生命周期", "Compose 弹窗打开时底层按钮无响应，关闭后恢复响应。"),
        DemoCase("A32", "输入焦点与系统键盘", "窗口与生命周期", "焦点输入节点、输入值和键盘调整布局可观察。"),
        DemoCase("A33", "Activity 重建与恢复", "窗口与生命周期", "旋转或重建后宿主、状态和节点句柄刷新。"),
        DemoCase("A34", "多 Activity 页面", "窗口与生命周期", "页面根节点和 Activity 标识随页面切换更新。"),
    )

    val supplemental = listOf(
        DemoCase("B01", "ImageButton 资源 ID 与描述", "原生 View 专项", "图标按钮通过 resource ID 和 contentDescription 定位。"),
        DemoCase("B02", "描述与文本相同", "原生 View 专项", "contentDescription 与 text 相同时不重复输出 label。"),
        DemoCase("B03", "可点击容器包裹文本", "原生 View 专项", "点击动作归属容器，子 TextView 文本保持独立。"),
        DemoCase("B04", "YAML 字符与隐藏节点", "原生 View 专项", "引号、井号、换行、emoji 与 GONE 节点可安全采集。"),
        DemoCase("B05", "六层 FrameLayout 包装", "原生 View 专项", "深层纯布局折叠后保留内部按钮。"),
        DemoCase("B06", "NodeAdapter 与虚拟子节点", "扩展节点", "自定义 View 适配器和虚拟 tag 适配器出现在同一子树。"),
        DemoCase("B07", "NodeProvider 虚拟子树", "扩展节点", "通过 ServiceLoader 注册的 Provider 返回带动作和 testId 的节点。"),
        DemoCase("B08", "SeekBar 当前值", "原生 View 专项", "进度条输出描述与当前值。"),
        DemoCase("B09", "自定义控件与只读输入", "原生 View 专项", "识别自定义输入与勾选状态，只读和禁用字段无 setText。"),
        DemoCase("B10", "深层无障碍树", "扩展节点", "32 层虚拟节点保留末端操作，循环引用不重复展开。"),
        DemoCase("B11", "滚动容器与边界", "滚动与坐标", "区分容器、可用的滚动动作和类名相似的普通文本。"),
        DemoCase("B12", "触摸拦截与控件动作", "遮挡与可见性", "透明监听器和禁用遮罩均拦截触摸，底层按钮标记遮挡者。"),
    )

    val all = core + supplemental

    fun find(id: String): DemoCase? = all.firstOrNull { it.id == id }
}

class CaseCatalogActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        actionBar?.hide()
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            fitsSystemWindows = true
            setPadding(dp(16), dp(16), dp(16), dp(8))
        }
        root.addView(label("Android 混合 UI 验证", 22f, true))
        root.addView(label("${DemoCases.core.size} 个核心用例与 ${DemoCases.supplemental.size} 个原生 View 专项。每项独立进入和采集。", 14f))
        val scroll = ScrollView(this)
        val list = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        (DemoCases.core + DemoCases.supplemental).groupBy { it.group }.forEach { (group, cases) ->
            list.addView(label(group, 17f, true))
            cases.forEach { demoCase ->
                val item = NativeButton(this).apply {
                    text = "${demoCase.id}  ${demoCase.title}"
                    contentDescription = "${demoCase.id}: ${demoCase.title}"
                    setOnClickListener {
                        startActivity(CaseScenarioActivity.intent(this@CaseCatalogActivity, demoCase.id))
                    }
                }
                list.addView(item, matchWrap())
            }
        }
        scroll.addView(list)
        root.addView(scroll, LinearLayout.LayoutParams(-1, 0, 1f))
        setContentView(root)
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()
    private fun label(text: String, size: Float, bold: Boolean = false) = TextView(this).apply {
        this.text = text
        textSize = size
        if (bold) setTypeface(typeface, Typeface.BOLD)
        setPadding(0, dp(8), 0, dp(8))
    }
    private fun matchWrap() = LinearLayout.LayoutParams(-1, -2)
}

class CaseScenarioActivity : ComponentActivity() {
    companion object {
        fun intent(context: Context, id: String) = android.content.Intent(context, CaseScenarioActivity::class.java)
            .putExtra("case_id", id)
    }

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        if (event.actionMasked == MotionEvent.ACTION_DOWN && demoCase?.id == "A15") {
            Log.i("DemoTap", "down ${event.rawX},${event.rawY}")
        }
        return super.dispatchTouchEvent(event)
    }

    private val demoCase by lazy { DemoCases.find(intent.getStringExtra("case_id").orEmpty()) }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val item = demoCase ?: run { finish(); return }
        actionBar?.hide()
        title = "${item.id} ${item.title}"
        val root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; fitsSystemWindows = true }
        root.addView(LinearLayout(this).apply {
            gravity = Gravity.CENTER_VERTICAL
            addView(NativeButton(context).apply {
                text = "返回目录"
                setOnClickListener { finish() }
            })
            addView(TextView(context).apply {
                text = "${item.id}  ${item.title}"
                textSize = 18f
                setPadding(dp(8), dp(8), dp(8), dp(8))
            })
        })
        val nativeCase = item in DemoCases.supplemental || item.id in setOf("A01", "A17", "A20", "A22", "A27", "A30")
        val caseRoot = if (nativeCase) {
            nativeScene(item)
        } else if (item.id in setOf("A10", "A11", "A12")) {
            siblingScene(item)
        } else {
            ComposeView(this).apply {
                id = io.github.mimichunterz.mobileuse.demo.R.id.case_compose_root
                setContent { CaseContent(item) }
            }
        }
        val content = if (nativeCase) {
            ScrollView(this).apply { isFillViewport = true; addView(caseRoot) }
        } else {
            caseRoot
        }
        root.addView(content, LinearLayout.LayoutParams(-1, 0, 1f))
        root.addView(TextView(this).apply {
            text = "预期：${item.expected}"
            textSize = 12f
            setPadding(dp(12), dp(8), dp(12), dp(8))
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        })
        setContentView(root)
    }

    private fun nativeScene(item: DemoCase): View {
        val body = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(12), dp(16), dp(12))
        }
        when (item.id) {
            "A01" -> {
                body.addView(EditText(this).apply { hint = "用户名"; setText("alice"); id = io.github.mimichunterz.mobileuse.demo.R.id.input_user })
                body.addView(NativeButton(this).apply { text = "提交" })
                body.addView(CheckBox(this).apply { text = "记住登录"; isChecked = true })
                body.addView(TextView(this).apply { text = "普通原生文本节点" })
            }
            "B01" -> body.addView(android.widget.ImageButton(this).apply {
                id = io.github.mimichunterz.mobileuse.demo.R.id.back_btn
                contentDescription = "返回"
                setImageResource(android.R.drawable.ic_media_previous)
            })
            "B02" -> body.addView(TextView(this).apply {
                text = "帮助"
                contentDescription = "帮助"
            })
            "B03" -> body.addView(LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                isClickable = true
                setPadding(0, dp(12), 0, dp(12))
                setOnClickListener { title = "已点击登录行" }
                addView(TextView(this@CaseScenarioActivity).apply { text = "登录"; textSize = 18f })
            })
            "B04" -> {
                body.addView(TextView(this).apply { text = "价格: \"¥99\" #promo\n限时特惠 🚀" })
                body.addView(TextView(this).apply { text = "隐藏文案"; visibility = View.GONE })
            }
            "B05" -> {
                var nested: View = NativeButton(this).apply { text = "深层确认" }
                repeat(6) {
                    nested = FrameLayout(this).apply { addView(nested) }
                }
                body.addView(nested)
            }
            "B06" -> body.addView(VipBadgeView(
                context = this,
                badgeTitle = "会员专属",
                tags = listOf(BadgeTag("tag_vip", "VIP"), BadgeTag("tag_discount", "9折")),
            ))
            "B07" -> body.addView(MockCanvasHostView(
                context = this,
                widgets = listOf(
                    MockCanvasWidget("Title", "自研引擎面板"),
                    MockCanvasWidget("Button", "立即体验", clickable = true, testTag = "canvas_cta"),
                ),
            ))
            "B08" -> body.addView(SeekBar(this).apply {
                max = 100
                progress = 65
                contentDescription = "音量"
            })
            "B09" -> {
                body.addView(EditText(this).apply { hint = "可编辑" })
                body.addView(EditText(this).apply { hint = "只读"; keyListener = null })
                body.addView(EditText(this).apply { hint = "禁用"; isEnabled = false })
                body.addView(AccessibleEditor(this))
                if (android.os.Build.VERSION.SDK_INT >= 36) {
                    body.addView(PartialSelection(this).apply { text = "部分勾选" })
                }
                body.addView(android.widget.CheckedTextView(this).apply {
                    text = "备用通知"
                    isChecked = false
                    val delegate = object : View.AccessibilityDelegate() {
                        override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
                            super.onInitializeAccessibilityNodeInfo(host, info)
                            info.contentDescription = "已开启备用通知"
                        }
                    }
                    setOnClickListener {
                        toggle()
                        setAccessibilityDelegate(if (isChecked) delegate else null)
                    }
                })
            }
            "B10" -> body.addView(DeepTreeView(this))
            "B11" -> {
                body.addView(RecyclerViewTitle(this).apply { text = "静态标题" })
                body.addView(ScrollView(this).apply {
                    contentDescription = "空容器"
                    isScrollContainer = true
                }, -1, dp(32))
                body.addView(ScrollView(this).apply {
                    contentDescription = "短内容"
                    isScrollContainer = true
                    addView(TextView(context).apply { text = "仅一行" })
                }, -1, dp(48))
                val strip = HorizontalStrip(this).apply {
                    contentDescription = "横向内容"
                    addView(LinearLayout(context).apply {
                        for (i in 1..12) addView(TextView(context).apply { text = "列 $i" }, dp(160), -1)
                    })
                }
                body.addView(strip, -1, dp(56))
                body.addView(NativeButton(this).apply {
                    text = "滚到末列"
                    setOnClickListener { strip.scrollTo(strip.getChildAt(0).width, 0) }
                })
                body.addView(DeclaredScroller(this))
            }
            "B12" -> {
                for (disabled in listOf(false, true)) {
                    body.addView(FrameLayout(this).apply {
                        addView(NativeButton(context).apply {
                            text = if (disabled) "禁用遮罩下方" else "触摸监听器下方"
                            setOnClickListener { text = "已触发" }
                        }, -1, -1)
                        addView(View(context).apply {
                            elevation = dp(16).toFloat()
                            if (disabled) {
                                isEnabled = false
                                isClickable = true
                                contentDescription = "禁用遮罩"
                                setBackgroundColor(0x33000000)
                            } else {
                                alpha = 0f
                                contentDescription = "透明监听器"
                                setOnTouchListener { _, _ -> true }
                            }
                        }, -1, -1)
                    }, -1, dp(56))
                }
            }
            "A17" -> {
                body.addView(NativeButton(this).apply { text = "禁用按钮"; isEnabled = false })
                body.addView(CheckBox(this).apply { text = "已选中"; isChecked = true })
                body.addView(NativeSwitch(this).apply { text = "启用通知"; isChecked = false })
                body.addView(EditText(this).apply { hint = "输入值"; setText("原生值") })
            }
            "A20" -> body.addView(AccessibleChartView(this, listOf("一季度" to 40, "二季度" to 85)))
            "A22" -> {
                val list = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
                (1..30).forEach { index -> list.addView(TextView(this).apply { text = "原生列表项 $index"; setPadding(dp(8), dp(12), 0, dp(12)) }) }
                body.addView(ScrollView(this).apply { addView(list) }, LinearLayout.LayoutParams(-1, dp(420)))
            }
            "A27" -> {
                body.addView(TextView(this).apply { text = "正常可见节点" })
                body.addView(TextView(this).apply { text = "GONE 节点"; visibility = View.GONE })
                body.addView(TextView(this).apply { text = "INVISIBLE 节点"; visibility = View.INVISIBLE })
                body.addView(TextView(this).apply { text = "透明节点 alpha=0"; alpha = 0f })
            }
            "A30" -> {
                var clickCount = 0
                val countLabel = TextView(this).apply { text = "底层点击次数：0" }
                body.addView(countLabel)
                body.addView(NativeButton(this).apply {
                    text = "点击底层按钮"
                    setOnClickListener {
                        clickCount += 1
                        countLabel.text = "底层点击次数：$clickCount"
                    }
                })
                body.addView(NativeButton(this).apply {
                    text = "打开原生 Dialog"
                    setOnClickListener {
                        AlertDialog.Builder(this@CaseScenarioActivity)
                            .setTitle("原生 Dialog")
                            .setMessage("弹窗打开时底层按钮不能响应。")
                            .setPositiveButton("关闭弹窗", null)
                            .setCancelable(false)
                            .show()
                    }
                })
            }
        }
        return body
    }

    private fun siblingScene(item: DemoCase): View {
        val frame = FrameLayout(this)
        val compose = ComposeView(this).apply {
            id = io.github.mimichunterz.mobileuse.demo.R.id.case_compose_root
            setContent { CaseContent(item) }
        }
        val native = when (item.id) {
            "A10" -> TextView(this).apply { text = "同级原生节点"; textSize = 18f }
            "A11" -> View(this).apply { isClickable = true; contentDescription = "原生遮挡层"; setBackgroundColor(0x99000000.toInt()) }
            "A12" -> NativeButton(this).apply { text = "被遮挡的原生按钮" }
            else -> null
        }
        when (item.id) {
            "A10" -> {
                frame.addView(requireNotNull(native), FrameLayout.LayoutParams(-1, dp(56), Gravity.TOP))
                frame.addView(compose, FrameLayout.LayoutParams(-1, -1).apply { topMargin = dp(64) })
            }
            "A11" -> {
                frame.addView(compose, FrameLayout.LayoutParams(-1, dp(130)))
                frame.addView(requireNotNull(native), FrameLayout.LayoutParams(dp(200), dp(52), Gravity.TOP or Gravity.CENTER_HORIZONTAL).apply { topMargin = dp(70) })
            }
            "A12" -> {
                frame.addView(requireNotNull(native), FrameLayout.LayoutParams(dp(240), dp(64), Gravity.TOP or Gravity.CENTER_HORIZONTAL).apply { topMargin = dp(64) })
                frame.addView(compose, FrameLayout.LayoutParams(-1, dp(130)))
            }
        }
        return frame
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()
}

@Composable
private fun CaseContent(item: DemoCase) {
    MaterialTheme {
        val context = LocalContext.current
        val counter = rememberSaveable { mutableStateOf(0) }
        val showNode = remember { mutableStateOf(true) }
        val checked = remember { mutableStateOf(true) }
        val enabled = remember { mutableStateOf(true) }
        val underClickCount = remember { mutableStateOf(0) }
        val textValue = remember { mutableStateOf("初始文本") }
        val dialog = remember { mutableStateOf(false) }
        val menuOpen = remember { mutableStateOf(false) }
        val body = Modifier.fillMaxWidth().padding(16.dp)
        Column(body.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text("CASE ${item.id}", Modifier.testTag("case-${item.id.lowercase()}"))
            when (item.id) {
                "A02" -> {
                    Text("Compose 页面节点", Modifier.testTag("compose-title"))
                    Button(onClick = { counter.value++ }, modifier = Modifier.testTag("compose-button")) { Text("提交 ${counter.value}") }
                    TextField("alice", {}, Modifier.testTag("compose-input"), label = { Text("用户名") })
                    Switch(checked.value, { checked.value = it }, Modifier.testTag("compose-switch"))
                }
                "A03" -> Column {
                    Text("原生 LinearLayout 父容器 → ComposeView")
                    Button(onClick = {}, Modifier.testTag("a03-compose-button")) { Text("Compose 子按钮") }
                }
                "A04" -> AndroidView(factory = { TextView(it).apply { text = "AndroidView 内嵌原生文本"; contentDescription = "a04-native-text" } }, modifier = Modifier.size(260.dp, 52.dp).testTag("a04-android-view"))
                "A05" -> AndroidView(factory = { context -> NativeButton(context).apply { text = "原生按钮"; contentDescription = "a05-native-button" } }, modifier = Modifier.size(240.dp, 64.dp).testTag("a05-android-button"))
                "A06" -> Column {
                    Text("View → Compose")
                    AndroidView(factory = { context -> NativeButton(context).apply { text = "Compose → View" } }, modifier = Modifier.size(240.dp, 64.dp).testTag("a06-native-button"))
                }
                "A07" -> AndroidView(factory = { context ->
                    LinearLayout(context).apply {
                        orientation = LinearLayout.VERTICAL
                        addView(ComposeView(context).apply {
                            id = io.github.mimichunterz.mobileuse.demo.R.id.case_compose_a07
                            setContent { Button(onClick = {}, Modifier.testTag("a07-inner-compose")) { Text("内层 Compose") } }
                        })
                    }
                }, modifier = Modifier.fillMaxWidth().height(90.dp).testTag("a07-native-bridge"))
                "A08" -> Column {
                    repeat(2) { index -> AndroidView(factory = { context -> ComposeView(context).apply {
                        id = if (index == 0) io.github.mimichunterz.mobileuse.demo.R.id.case_compose_a08_first else io.github.mimichunterz.mobileuse.demo.R.id.case_compose_a08_second
                        setContent { Text("挂载点 ${index + 1}", Modifier.testTag("a08-child-$index")) }
                    } }, modifier = Modifier.fillMaxWidth().height(60.dp).testTag("a08-host-$index")) }
                }
                "A09" -> Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    repeat(3) { index -> AndroidView(factory = { context -> TextView(context).apply { text = "原生 $index"; contentDescription = "native-$index" } }, modifier = Modifier.size(95.dp, 56.dp).testTag("a09-native-$index")) }
                }
                "A10" -> Column {
                    Text("同级 Compose 节点", Modifier.testTag("a10-compose-sibling"))
                }
                "A11" -> Box(Modifier.size(260.dp, 100.dp)) {
                    Text("被原生层覆盖的 Compose 按钮", Modifier.align(Alignment.Center).clickable {}.testTag("a11-covered-compose"))
                }
                "A12" -> Box(Modifier.size(260.dp, 100.dp)) {
                    Box(Modifier.size(180.dp, 42.dp).align(Alignment.Center).background(androidx.compose.ui.graphics.Color(0x66000000)).clickable {}.testTag("a12-compose-cover")) { Text("Compose 覆盖层") }
                }
                "A13" -> Box { Box { Box { Button(onClick = {}, Modifier.testTag("a13-deep-button")) { Text("深层混合节点") } } } }
                "A14" -> {
                    Button(onClick = { showNode.value = !showNode.value }, Modifier.testTag("a14-toggle")) { Text("切换节点") }
                    if (showNode.value) Text("动态节点：存在", Modifier.testTag("a14-dynamic"))
                }
                "A15" -> {
                    Text("当前值：${counter.value}", Modifier.testTag("a15-current-value"))
                    Button(onClick = { counter.value++ }, Modifier.testTag("a15-increment")) { Text("递增") }
                }
                "A16" -> {
                    Switch(enabled.value, { enabled.value = it }, Modifier.testTag("a16-enabled"))
                    Checkbox(checked.value, { checked.value = it }, Modifier.testTag("a16-checked"))
                    Button(onClick = {}, enabled = enabled.value, modifier = Modifier.testTag("a16-action")) { Text("受启用状态控制") }
                }
                "A18" -> {
                    Text("正文与描述不同", Modifier.semantics { contentDescription = "独立描述" }.testTag("a18-described-text"))
                    TextField(textValue.value, { textValue.value = it }, label = { Text("姓名") }, modifier = Modifier.testTag("a18-input"))
                    Text("hint 与 value 对照：待输入 / alice", Modifier.testTag("a18-hint-value"))
                }
                "A19" -> {
                    Button(onClick = {}, Modifier.testTag("save_profile")) { Text("保存资料") }
                    AndroidView(factory = { context -> NativeButton(context).apply { id = io.github.mimichunterz.mobileuse.demo.R.id.back_btn; text = "资源 ID 按钮" } }, modifier = Modifier.size(240.dp, 58.dp).testTag("a19-native-id"))
                }
                "A21" -> {
                    Text("未合并父节点", Modifier.testTag("a21-parent"))
                    Text("子文本甲", Modifier.testTag("a21-child-a"))
                    Text("子文本乙", Modifier.testTag("a21-child-b"))
                    Column(Modifier.semantics(mergeDescendants = true) {}.testTag("a21-merged")) {
                        Text("合并语义容器")
                        Text("合并子文本", Modifier.testTag("a21-merged-child"))
                    }
                }
                "A23" -> LazyColumn(Modifier.height(380.dp).testTag("a23-list")) { items((1..50).toList()) { Text("Compose 懒加载项 $it", Modifier.fillMaxWidth().height(48.dp).testTag("a23-item-$it")) } }
                "A24" -> Column(Modifier.height(400.dp).verticalScroll(rememberScrollState())) {
                    Text("混合滚动容器")
                    AndroidView(factory = { TextView(it).apply { text = "滚动中的原生节点" } }, modifier = Modifier.size(260.dp, 64.dp).testTag("a24-native-scroll-child"))
                    repeat(8) { Text("Compose 滚动项 $it", Modifier.height(48.dp).testTag("a24-compose-$it")) }
                    AndroidView(factory = { TextView(it).apply { text = "列表末尾原生节点" } }, modifier = Modifier.size(260.dp, 64.dp).testTag("a24-native-tail"))
                }
                "A25" -> Column(Modifier.height(64.dp).verticalScroll(rememberScrollState()).testTag("a25-clipping-parent")) {
                    Text("容器顶部")
                    AndroidView(factory = { TextView(it).apply { text = "部分裁剪的原生文本" } }, modifier = Modifier.size(260.dp, 70.dp).testTag("a25-partial-native"))
                    Text("容器底部", Modifier.testTag("a25-clipped-compose"))
                }
                "A26" -> {
                    Text("先滚动下方区域，再观察离屏节点")
                    Column(Modifier.height(210.dp).verticalScroll(rememberScrollState()).testTag("a26-scroll")) {
                        Text("顶部锚点", Modifier.height(280.dp))
                        Text("向下离屏节点", Modifier.height(60.dp).testTag("a26-below"))
                        Text("底部锚点", Modifier.height(500.dp))
                    }
                }
                "A28" -> Box(Modifier.size(280.dp, 180.dp)) {
                    Button(onClick = {}, modifier = Modifier.graphicsLayer(scaleX = 0.8f, rotationZ = 8f).testTag("a28-transformed")) { Text("旋转缩放") }
                    AndroidView(factory = { TextView(it).apply { text = "原生变换参考"; scaleX = 0.8f; rotation = 8f } }, modifier = Modifier.size(130.dp, 42.dp).align(Alignment.BottomEnd).testTag("a28-native-reference"))
                }
                "A29" -> Box(Modifier.size(270.dp, 110.dp)) {
                    Button(onClick = {}, modifier = Modifier.testTag("a29-under")) { Text("底层按钮") }
                    Text("上层文字", Modifier.padding(start = 36.dp, top = 18.dp).background(androidx.compose.ui.graphics.Color.Yellow).clickable {}.testTag("a29-over"))
                }
                "A31" -> {
                    Button(onClick = { dialog.value = true }, Modifier.testTag("a31-open-dialog")) { Text("打开 Compose Dialog") }
                    Button(onClick = { menuOpen.value = true }, Modifier.testTag("a31-open-popup")) { Text("打开 Compose Popup") }
                    DropdownMenu(expanded = menuOpen.value, onDismissRequest = { menuOpen.value = false }) {
                        DropdownMenuItem(onClick = { menuOpen.value = false }) { Text("Popup 菜单项", Modifier.testTag("a31-popup-item")) }
                    }
                    Text("Dialog 背后的节点", Modifier.testTag("a31-under-dialog"))
                    Text("底层点击次数：${underClickCount.value}", Modifier.testTag("a31-under-count"))
                    Button(onClick = { underClickCount.value++ }, Modifier.testTag("a31-under-button")) {
                        Text("点击底层按钮")
                    }
                    if (dialog.value) Dialog(onDismissRequest = {}) {
                        Column(Modifier.background(androidx.compose.ui.graphics.Color.White).padding(24.dp)) {
                            Text("Compose Dialog", Modifier.testTag("a31-dialog-title"))
                            Button(onClick = { dialog.value = false }, Modifier.testTag("a31-dialog-close")) { Text("关闭弹窗") }
                        }
                    }
                }
                "A32" -> {
                    TextField(textValue.value, { textValue.value = it }, label = { Text("获取焦点并输入") }, modifier = Modifier.testTag("a32-focused-input"))
                    Text("键盘显示后检查本节点", Modifier.testTag("a32-observer"))
                }
                "A33" -> {
                    Text("Activity 重建后检查状态是否保留")
                    Button(onClick = { counter.value++ }, Modifier.testTag("a33-state-button")) { Text("重建计数 ${counter.value}") }
                    Button(onClick = { (context as? Activity)?.recreate() }, Modifier.testTag("a33-recreate")) { Text("重建 Activity") }
                }
                "A34" -> {
                    Text("当前页面由 CaseScenarioActivity 承载")
                    Button(onClick = { context.startActivity(android.content.Intent(context, SecondaryCaseActivity::class.java)) }, Modifier.testTag("a34-open-secondary")) { Text("打开第二个 Activity") }
                }
                else -> Text("场景未配置")
            }
        }
    }
}

class SecondaryCaseActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(TextView(this).apply {
            text = "第二个 Activity 页面\n返回后重新采集 A34"
            textSize = 22f
            setPadding(32, 64, 32, 32)
        })
    }
}
