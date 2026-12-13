package io.github.mimichunterz.mobileuse.demo.debug

import android.os.Bundle
import android.view.View
import android.widget.FrameLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.Button
import androidx.compose.material.Switch
import androidx.compose.material.Text
import androidx.compose.material.TextField
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView

class ComposeActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val compose = ComposeView(this).apply {
            if (intent.getBooleanExtra("transform", false)) {
                pivotX = 0f
                pivotY = 0f
                scaleX = 0.75f
                rotation = 5f
            }
            setContent {
                Column {
                    Box {
                        Box {
                            Button(onClick = {}, modifier = Modifier.testTag("submit")) { Text("提交") }
                        }
                    }
                    TextField("alice", {}, Modifier.testTag("input"))
                    Switch(true, {}, Modifier.testTag("enabled"))
                    AndroidView(
                        factory = { TextView(it).apply { text = "内嵌原生文本" } },
                        modifier = Modifier.size(120.dp, 36.dp).testTag("interop"),
                    )
                    Box {
                        for (i in 1..2) {
                            AndroidView(
                                factory = { TextView(it).apply { text = "重叠原生$i" } },
                                modifier = Modifier.size(100.dp, 32.dp).testTag("overlap$i"),
                            )
                        }
                    }
                    Column(Modifier.height(40.dp).verticalScroll(rememberScrollState())) {
                        AndroidView(
                            factory = { TextView(it).apply { text = "部分裁剪" } },
                            modifier = Modifier.size(140.dp, 55.dp).testTag("partial"),
                        )
                        Text("裁剪行", Modifier.testTag("clipped"))
                    }
                    Box {
                        Text("下层标题", Modifier.size(140.dp, 36.dp).testTag("under-title"))
                        Box(Modifier.testTag("overlay-container")) {
                            Text("搜索设置", Modifier.testTag("search-hint"))
                            BasicTextField(
                                value = "",
                                onValueChange = {},
                                modifier = Modifier.size(140.dp, 36.dp).testTag("overlay-target"),
                            )
                        }
                    }
                    LazyColumn(Modifier.height(90.dp).testTag("list")) {
                        items(20) { Text("条目$it", Modifier.height(30.dp)) }
                    }
                }
            }
        }
        setContentView(FrameLayout(this).apply {
            addView(compose)
            val size = (48 * resources.displayMetrics.density).toInt()
            addView(View(context).apply { alpha = 0f; isClickable = true }, size * 2, size)
        })
    }
}
