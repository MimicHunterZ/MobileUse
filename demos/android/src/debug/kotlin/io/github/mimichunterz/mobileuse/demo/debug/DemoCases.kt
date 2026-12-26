package io.github.mimichunterz.mobileuse.demo.debug

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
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
import io.github.mimichunterz.mobileuse.demo.MainActivity
import io.github.mimichunterz.mobileuse.demo.MockCanvasHostView
import io.github.mimichunterz.mobileuse.demo.MockCanvasWidget
import io.github.mimichunterz.mobileuse.demo.VipBadgeView
import kotlinx.coroutines.delay
import org.json.JSONArray

private data class DemoCase(
    val id: String,
    val title: String,
    val group: String,
    val expected: String,
    val native: Boolean,
    val report: Boolean,
) {
    fun intent(context: Context): Intent {
        if (report) return CaseScenarioActivity.intent(context, id)
        val scene = id.substringAfter('/')
        return when (id.substringBefore('/')) {
            "view" -> Intent(context, TapAreaActivity::class.java).putExtra("scene", scene)
            "compose" -> Intent(context, ComposeTapActivity::class.java).putExtra("scene", scene)
            "input" -> Intent(context, ReferenceTapActivity::class.java)
            "snapshot" -> {
                val target = if (native) MainActivity::class.java else ComposeActivity::class.java
                Intent(context, target).apply {
                    if (scene != "view" && scene != "compose") putExtra(scene, true)
                }
            }
            else -> error("Unknown scene: $id")
        }
    }
}

private fun Context.scenarios(): List<DemoCase> {
    val items = JSONArray(assets.open("scenarios.json").bufferedReader().use { it.readText() })
    return List(items.length()) { index ->
        val item = items.getJSONObject(index)
        DemoCase(
            item.getString("id"),
            item.getString("title"),
            item.getString("group"),
            item.getString("description"),
            item.getString("toolkit") == "view",
            item.getBoolean("report"),
        )
    }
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
        val scenarios = scenarios()
        if (savedInstanceState == null) {
            intent.getStringExtra("scene")?.let { scene ->
                val target = scenarios.singleOrNull { it.id == scene }?.intent(this)
                if (target == null) {
                    finish()
                    return
                }
                startActivity(target)
            }
        }
        root.addView(label("共 ${scenarios.size} 个场景，点击进入详情。", 14f))
        val scroll = ScrollView(this)
        val list = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        scenarios.groupBy { it.group }.forEach { (group, cases) ->
            list.addView(label(group, 17f, true))
            cases.forEach { demoCase ->
                val item = NativeButton(this).apply {
                    text = "${demoCase.id}  ${demoCase.title}"
                    contentDescription = "${demoCase.id}: ${demoCase.title}"
                    setOnClickListener {
                        startActivity(demoCase.intent(this@CaseCatalogActivity))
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
        fun intent(context: Context, id: String) = Intent(context, CaseScenarioActivity::class.java)
            .putExtra("scene", id)
    }

    suspend fun userName(): String = findViewById<EditText>(io.github.mimichunterz.mobileuse.demo.R.id.input_user).text.toString()

    suspend fun renameUser(name: String, delayMillis: Long): String {
        require(delayMillis >= 0) { "Invalid delay" }
        delay(delayMillis)
        require(name.isNotBlank()) { "Missing user name" }
        findViewById<EditText>(io.github.mimichunterz.mobileuse.demo.R.id.input_user).setText(name)
        return userName()
    }

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        if (event.actionMasked == MotionEvent.ACTION_DOWN && demoCase?.id == "state/counter") {
            Log.i("DemoTap", "down ${event.rawX},${event.rawY}")
        }
        return super.dispatchTouchEvent(event)
    }

    private val demoCase by lazy { scenarios().singleOrNull { it.report && it.id == intent.getStringExtra("scene") } }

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
        val nativeCase = item.native
        val caseRoot = if (nativeCase) {
            nativeScene(item)
        } else if (item.id in setOf("interop/siblings", "overlap/native-cover", "overlap/compose-cover")) {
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
            "structure/native" -> {
                body.addView(EditText(this).apply { hint = "用户名"; setText("alice"); id = io.github.mimichunterz.mobileuse.demo.R.id.input_user })
                body.addView(NativeButton(this).apply { text = "提交" })
                body.addView(CheckBox(this).apply { text = "记住登录"; isChecked = true })
                body.addView(TextView(this).apply { text = "普通原生文本节点" })
            }
            "semantics/image-button" -> body.addView(android.widget.ImageButton(this).apply {
                id = io.github.mimichunterz.mobileuse.demo.R.id.back_btn
                contentDescription = "返回"
                setImageResource(android.R.drawable.ic_media_previous)
            })
            "semantics/duplicate-label" -> body.addView(TextView(this).apply {
                text = "帮助"
                contentDescription = "帮助"
            })
            "semantics/clickable-parent" -> body.addView(LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                isClickable = true
                setPadding(0, dp(12), 0, dp(12))
                setOnClickListener { title = "已点击登录行" }
                addView(TextView(this@CaseScenarioActivity).apply { text = "登录"; textSize = 18f })
            })
            "semantics/special-text" -> {
                body.addView(TextView(this).apply { text = "价格: \"¥99\" #promo\n限时特惠 🚀" })
                body.addView(TextView(this).apply { text = "隐藏文案"; visibility = View.GONE })
            }
            "structure/deep-layout" -> {
                var nested: View = NativeButton(this).apply { text = "深层确认" }
                repeat(6) {
                    nested = FrameLayout(this).apply { addView(nested) }
                }
                body.addView(nested)
            }
            "extensions/adapter" -> body.addView(VipBadgeView(
                context = this,
                badgeTitle = "会员专属",
                tags = listOf(BadgeTag("tag_vip", "VIP"), BadgeTag("tag_discount", "9折")),
            ))
            "extensions/provider" -> body.addView(MockCanvasHostView(
                context = this,
                widgets = listOf(
                    MockCanvasWidget("Title", "自研引擎面板"),
                    MockCanvasWidget("Button", "立即体验", clickable = true, testTag = "canvas_cta"),
                ),
            ))
            "semantics/progress" -> body.addView(SeekBar(this).apply {
                max = 100
                progress = 65
                contentDescription = "音量"
            })
            "semantics/editability" -> {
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
            "extensions/deep-tree" -> body.addView(DeepTreeView(this))
            "scroll/boundaries" -> {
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
            "overlap/blockers" -> {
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
            "semantics/native-state" -> {
                body.addView(NativeButton(this).apply { text = "禁用按钮"; isEnabled = false })
                body.addView(CheckBox(this).apply { text = "已选中"; isChecked = true })
                body.addView(NativeSwitch(this).apply { text = "启用通知"; isChecked = false })
                body.addView(EditText(this).apply { hint = "输入值"; setText("原生值") })
            }
            "semantics/virtual-chart" -> body.addView(AccessibleChartView(this, listOf("一季度" to 40, "二季度" to 85)))
            "scroll/native" -> {
                val list = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
                (1..30).forEach { index -> list.addView(TextView(this).apply { text = "原生列表项 $index"; setPadding(dp(8), dp(12), 0, dp(12)) }) }
                body.addView(ScrollView(this).apply { addView(list) }, LinearLayout.LayoutParams(-1, dp(420)))
            }
            "geometry/visibility" -> {
                body.addView(TextView(this).apply { text = "正常可见节点" })
                body.addView(TextView(this).apply { text = "GONE 节点"; visibility = View.GONE })
                body.addView(TextView(this).apply { text = "INVISIBLE 节点"; visibility = View.INVISIBLE })
                body.addView(TextView(this).apply { text = "透明节点 alpha=0"; alpha = 0f })
            }
            "windows/native-dialog" -> {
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
            "interop/siblings" -> TextView(this).apply { text = "同级原生节点"; textSize = 18f }
            "overlap/native-cover" -> View(this).apply { isClickable = true; contentDescription = "原生遮挡层"; setBackgroundColor(0x99000000.toInt()) }
            "overlap/compose-cover" -> NativeButton(this).apply { text = "被遮挡的原生按钮" }
            else -> null
        }
        when (item.id) {
            "interop/siblings" -> {
                frame.addView(requireNotNull(native), FrameLayout.LayoutParams(-1, dp(56), Gravity.TOP))
                frame.addView(compose, FrameLayout.LayoutParams(-1, -1).apply { topMargin = dp(64) })
            }
            "overlap/native-cover" -> {
                frame.addView(compose, FrameLayout.LayoutParams(-1, dp(130)))
                frame.addView(requireNotNull(native), FrameLayout.LayoutParams(dp(200), dp(52), Gravity.TOP or Gravity.CENTER_HORIZONTAL).apply { topMargin = dp(70) })
            }
            "overlap/compose-cover" -> {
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
                "structure/compose" -> {
                    Text("Compose 页面节点", Modifier.testTag("compose-title"))
                    Button(onClick = { counter.value++ }, modifier = Modifier.testTag("compose-button")) { Text("提交 ${counter.value}") }
                    TextField("alice", {}, Modifier.testTag("compose-input"), label = { Text("用户名") })
                    Switch(checked.value, { checked.value = it }, Modifier.testTag("compose-switch"))
                }
                "interop/compose-host" -> Column {
                    Text("原生 LinearLayout 父容器 → ComposeView")
                    Button(onClick = {}, Modifier.testTag("interop-compose-host-compose-button")) { Text("Compose 子按钮") }
                }
                "interop/native-text" -> AndroidView(factory = { TextView(it).apply { text = "AndroidView 内嵌原生文本"; contentDescription = "interop-native-text-native-text" } }, modifier = Modifier.size(260.dp, 52.dp).testTag("interop-native-text-android-view"))
                "interop/native-button" -> AndroidView(factory = { context -> NativeButton(context).apply { text = "原生按钮"; contentDescription = "interop-native-button-native-button" } }, modifier = Modifier.size(240.dp, 64.dp).testTag("interop-native-button-android-button"))
                "interop/round-trip" -> Column {
                    Text("View → Compose")
                    AndroidView(factory = { context -> NativeButton(context).apply { text = "Compose → View" } }, modifier = Modifier.size(240.dp, 64.dp).testTag("interop-round-trip-native-button"))
                }
                "interop/nested-hosts" -> AndroidView(factory = { context ->
                    LinearLayout(context).apply {
                        orientation = LinearLayout.VERTICAL
                        addView(ComposeView(context).apply {
                            id = io.github.mimichunterz.mobileuse.demo.R.id.nested_compose
                            setContent { Button(onClick = {}, Modifier.testTag("interop-nested-hosts-inner-compose")) { Text("内层 Compose") } }
                        })
                    }
                }, modifier = Modifier.fillMaxWidth().height(90.dp).testTag("interop-nested-hosts-native-bridge"))
                "interop/compose-hosts" -> Column {
                    repeat(2) { index -> AndroidView(factory = { context -> ComposeView(context).apply {
                        id = if (index == 0) io.github.mimichunterz.mobileuse.demo.R.id.compose_host_first else io.github.mimichunterz.mobileuse.demo.R.id.compose_host_second
                        setContent { Text("挂载点 ${index + 1}", Modifier.testTag("interop-compose-hosts-child-$index")) }
                    } }, modifier = Modifier.fillMaxWidth().height(60.dp).testTag("interop-compose-hosts-host-$index")) }
                }
                "interop/native-hosts" -> Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    repeat(3) { index -> AndroidView(factory = { context -> TextView(context).apply { text = "原生 $index"; contentDescription = "native-$index" } }, modifier = Modifier.size(95.dp, 56.dp).testTag("interop-native-hosts-native-$index")) }
                }
                "interop/siblings" -> Column {
                    Text("同级 Compose 节点", Modifier.testTag("interop-siblings-compose-sibling"))
                }
                "overlap/native-cover" -> Box(Modifier.size(260.dp, 100.dp)) {
                    Text("被原生层覆盖的 Compose 按钮", Modifier.align(Alignment.Center).clickable {}.testTag("overlap-native-cover-covered-compose"))
                }
                "overlap/compose-cover" -> Box(Modifier.size(260.dp, 100.dp)) {
                    Box(Modifier.size(180.dp, 42.dp).align(Alignment.Center).background(androidx.compose.ui.graphics.Color(0x66000000)).clickable {}.testTag("overlap-compose-cover-compose-cover")) { Text("Compose 覆盖层") }
                }
                "interop/deep" -> Box { Box { Box { Button(onClick = {}, Modifier.testTag("interop-deep-deep-button")) { Text("深层混合节点") } } } }
                "state/conditional" -> {
                    Button(onClick = { showNode.value = !showNode.value }, Modifier.testTag("state-conditional-toggle")) { Text("切换节点") }
                    if (showNode.value) Text("动态节点：存在", Modifier.testTag("state-conditional-dynamic"))
                }
                "state/counter" -> {
                    Text("当前值：${counter.value}", Modifier.testTag("state-counter-current-value"))
                    Button(onClick = { counter.value++ }, Modifier.testTag("state-counter-increment")) { Text("递增") }
                }
                "state/controls" -> {
                    Switch(enabled.value, { enabled.value = it }, Modifier.testTag("state-controls-enabled"))
                    Checkbox(checked.value, { checked.value = it }, Modifier.testTag("state-controls-checked"))
                    Button(onClick = {}, enabled = enabled.value, modifier = Modifier.testTag("state-controls-action")) { Text("受启用状态控制") }
                }
                "semantics/text-fields" -> {
                    Text("正文与描述不同", Modifier.semantics { contentDescription = "独立描述" }.testTag("semantics-text-fields-described-text"))
                    TextField(textValue.value, { textValue.value = it }, label = { Text("姓名") }, modifier = Modifier.testTag("semantics-text-fields-input"))
                    Text("hint 与 value 对照：待输入 / alice", Modifier.testTag("semantics-text-fields-hint-value"))
                }
                "semantics/ids" -> {
                    Button(onClick = {}, Modifier.testTag("save_profile")) { Text("保存资料") }
                    AndroidView(factory = { context -> NativeButton(context).apply { id = io.github.mimichunterz.mobileuse.demo.R.id.back_btn; text = "资源 ID 按钮" } }, modifier = Modifier.size(240.dp, 58.dp).testTag("semantics-ids-native-id"))
                }
                "semantics/merged" -> {
                    Text("未合并父节点", Modifier.testTag("semantics-merged-parent"))
                    Text("子文本甲", Modifier.testTag("semantics-merged-child-a"))
                    Text("子文本乙", Modifier.testTag("semantics-merged-child-b"))
                    Column(Modifier.semantics(mergeDescendants = true) {}.testTag("semantics-merged-merged")) {
                        Text("合并语义容器")
                        Text("合并子文本", Modifier.testTag("semantics-merged-merged-child"))
                    }
                }
                "scroll/lazy" -> LazyColumn(Modifier.height(380.dp).testTag("scroll-lazy-list")) { items((1..50).toList()) { Text("Compose 懒加载项 $it", Modifier.fillMaxWidth().height(48.dp).testTag("scroll-lazy-item-$it")) } }
                "scroll/mixed" -> Column(Modifier.height(400.dp).verticalScroll(rememberScrollState())) {
                    Text("混合滚动容器")
                    AndroidView(factory = { TextView(it).apply { text = "滚动中的原生节点" } }, modifier = Modifier.size(260.dp, 64.dp).testTag("scroll-mixed-native-scroll-child"))
                    repeat(8) { Text("Compose 滚动项 $it", Modifier.height(48.dp).testTag("scroll-mixed-compose-$it")) }
                    AndroidView(factory = { TextView(it).apply { text = "列表末尾原生节点" } }, modifier = Modifier.size(260.dp, 64.dp).testTag("scroll-mixed-native-tail"))
                }
                "geometry/clipping" -> Column(Modifier.height(64.dp).verticalScroll(rememberScrollState()).testTag("geometry-clipping-clipping-parent")) {
                    Text("容器顶部")
                    AndroidView(factory = { TextView(it).apply { text = "部分裁剪的原生文本" } }, modifier = Modifier.size(260.dp, 70.dp).testTag("geometry-clipping-partial-native"))
                    Text("容器底部", Modifier.testTag("geometry-clipping-clipped-compose"))
                }
                "geometry/offscreen" -> {
                    Text("先滚动下方区域，再观察离屏节点")
                    Column(Modifier.height(210.dp).verticalScroll(rememberScrollState()).testTag("geometry-offscreen-scroll")) {
                        Text("顶部锚点", Modifier.height(280.dp))
                        Text("向下离屏节点", Modifier.height(60.dp).testTag("geometry-offscreen-below"))
                        Text("底部锚点", Modifier.height(500.dp))
                    }
                }
                "geometry/transforms" -> Box(Modifier.size(280.dp, 180.dp)) {
                    Button(onClick = {}, modifier = Modifier.graphicsLayer(scaleX = 0.8f, rotationZ = 8f).testTag("geometry-transforms-transformed")) { Text("旋转缩放") }
                    AndroidView(factory = { TextView(it).apply { text = "原生变换参考"; scaleX = 0.8f; rotation = 8f } }, modifier = Modifier.size(130.dp, 42.dp).align(Alignment.BottomEnd).testTag("geometry-transforms-native-reference"))
                }
                "overlap/siblings" -> Box(Modifier.size(270.dp, 110.dp)) {
                    Button(onClick = {}, modifier = Modifier.testTag("overlap-siblings-under")) { Text("底层按钮") }
                    Text("上层文字", Modifier.padding(start = 36.dp, top = 18.dp).background(androidx.compose.ui.graphics.Color.Yellow).clickable {}.testTag("overlap-siblings-over"))
                }
                "windows/compose-modal" -> {
                    Button(onClick = { dialog.value = true }, Modifier.testTag("windows-compose-modal-open-dialog")) { Text("打开 Compose Dialog") }
                    Button(onClick = { menuOpen.value = true }, Modifier.testTag("windows-compose-modal-open-popup")) { Text("打开 Compose Popup") }
                    DropdownMenu(expanded = menuOpen.value, onDismissRequest = { menuOpen.value = false }) {
                        DropdownMenuItem(onClick = { menuOpen.value = false }) { Text("Popup 菜单项", Modifier.testTag("windows-compose-modal-popup-item")) }
                    }
                    Text("Dialog 背后的节点", Modifier.testTag("windows-compose-modal-under-dialog"))
                    Text("底层点击次数：${underClickCount.value}", Modifier.testTag("windows-compose-modal-under-count"))
                    Button(onClick = { underClickCount.value++ }, Modifier.testTag("windows-compose-modal-under-button")) {
                        Text("点击底层按钮")
                    }
                    if (dialog.value) Dialog(onDismissRequest = {}) {
                        Column(Modifier.background(androidx.compose.ui.graphics.Color.White).padding(24.dp)) {
                            Text("Compose Dialog", Modifier.testTag("windows-compose-modal-dialog-title"))
                            Button(onClick = { dialog.value = false }, Modifier.testTag("windows-compose-modal-dialog-close")) { Text("关闭弹窗") }
                        }
                    }
                }
                "windows/keyboard" -> {
                    TextField(textValue.value, { textValue.value = it }, label = { Text("获取焦点并输入") }, modifier = Modifier.testTag("windows-keyboard-focused-input"))
                    Text("键盘显示后检查本节点", Modifier.testTag("windows-keyboard-observer"))
                }
                "lifecycle/recreation" -> {
                    Text("Activity 重建后检查状态是否保留")
                    Button(onClick = { counter.value++ }, Modifier.testTag("lifecycle-recreation-state-button")) { Text("重建计数 ${counter.value}") }
                    Button(onClick = { (context as? Activity)?.recreate() }, Modifier.testTag("lifecycle-recreation-recreate")) { Text("重建 Activity") }
                }
                "lifecycle/navigation" -> {
                    Text("当前页面由 CaseScenarioActivity 承载")
                    Button(onClick = { context.startActivity(Intent(context, SecondaryCaseActivity::class.java)) }, Modifier.testTag("lifecycle-navigation-open-secondary")) { Text("打开第二个 Activity") }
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
            text = "第二个 Activity 页面\n返回后重新采集 lifecycle/navigation"
            textSize = 22f
            setPadding(32, 64, 32, 32)
        })
    }
}
