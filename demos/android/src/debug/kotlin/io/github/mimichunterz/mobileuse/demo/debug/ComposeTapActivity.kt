package io.github.mimichunterz.mobileuse.demo.debug

import android.os.Build
import android.os.Bundle
import android.util.Log
import android.view.MotionEvent
import android.view.View
import android.widget.Button as AndroidButton
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.Button
import androidx.compose.material.TextField
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.movableContentOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import kotlinx.coroutines.launch
import org.json.JSONObject

class ComposeTapActivity : ComponentActivity() {
    @Suppress("DEPRECATION")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (intent.getStringExtra("scene") == "move-host") {
            setContentView(movingGesture())
            return
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            window.setDecorFitsSystemWindows(false)
        } else {
            window.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_LAYOUT_STABLE or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
        }
        setContentView(ComposeView(this).apply {
            setContent {
                Box(Modifier.fillMaxSize()) {
                    when (intent.getStringExtra("scene")) {
                        "padding" -> {
                            Box(area(300, 400, 320, 200).testTag("base").clickable { record("base") })
                            Box(area(100, 300, 500, 400).testTag("overlay").clickable { record("overlay") }.padding(24.dp))
                            Box(area(300, 900, 300, 200).testTag("lower").clickable { record("lower") })
                            Box(area(100, 800, 500, 400).padding(24.dp).clickable { record("inner") })
                            Box(area(300, 1400, 320, 200).testTag("bottom").clickable { record("bottom") })
                            Box(area(100, 1300, 500, 400).clickable { record("shifted") }.offset { IntOffset(-100, 0) })
                        }
                        "keyboard" -> Keyboard()
                        "editor" -> Editor()
                        "scroll" -> Scroll()
                        "swipe" -> SwipeList(false)
                        "interop" -> SwipeList(true)
                        else -> Controls()
                    }
                }
            }
        })
    }

    private fun movingGesture(): View {
        var destination by mutableIntStateOf(0)
        val content = movableContentOf {
            BasicText("Gesture", Modifier.testTag("moving").pointerInput(Unit) {
                detectTapGestures { record("moving") }
            })
        }
        return LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            repeat(2) { index ->
                if (index == 1) {
                    addView(AndroidButton(context).apply {
                        text = "Move"
                        setOnClickListener { destination = 1 - destination }
                    })
                }
                addView(ComposeView(context).apply {
                    setContent {
                        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                            if (index == destination) content()
                        }
                    }
                }, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f))
            }
        }
    }

    override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
        if (ev.actionMasked == MotionEvent.ACTION_DOWN) Log.i(TAG, "down ${ev.rawX} ${ev.rawY}")
        return super.dispatchTouchEvent(ev)
    }

    private fun record(name: String) {
        Log.i(TAG, "call $name")
    }

    @Composable
    private fun area(x: Int, y: Int, width: Int, height: Int) = with(LocalDensity.current) {
        Modifier.offset { IntOffset(x, y) }.requiredSize(width.toDp(), height.toDp())
    }

    @Composable
    private fun Controls() {
        var count by remember { mutableIntStateOf(0) }
        Button(onClick = { record("button"); count++ }, modifier = area(0, 180, 440, 150).testTag("button")) {
            BasicText("Press $count")
        }
        Box(area(490, 180, 400, 150).testTag("custom").clickable { record("custom") })
        Box(area(480, 360, 400, 140).clearAndSetSemantics {}) {
            Native("nestedNative", Modifier.fillMaxSize())
        }
        BasicText("Gesture", area(0, 360, 400, 140).pointerInput(Unit) {
            detectTapGestures { record("gesture") }
        })
        Box(area(0, 530, 900, 140).testTag("card").clickable { record("card") }) {
            BasicText("Favorite", area(0, 0, 600, 140).clickable { record("favorite") })
        }
        Box(area(0, 690, 420, 140)) {
            BasicText("Home", area(40, 70, 290, 65))
            Box(Modifier.fillMaxSize().clickable { record("nav") })
        }
        Box(area(0, 862, 866, 160).testTag("back").clickable { record("back") })
        Box(area(0, 862, 604, 160).pointerInput(Unit) { detectTapGestures { record("front") } })
        Native("nativeBack", area(0, 1050, 900, 150).testTag("mount-nativeBack"))
        Box(area(0, 1050, 580, 150).clickable { record("composeFront") })
        Box(area(0, 1230, 900, 150).testTag("composeBack").clickable { record("composeBack") })
        Native("nativeFront", area(0, 1230, 560, 150).testTag("mount-nativeFront"))
        Box(area(90, 1470, 330, 140).graphicsLayer { rotationZ = 20f }) {
            BasicText("Rotated", Modifier.fillMaxSize().clickable { record("rotated") })
        }
        Box(area(560, 1470, 260, 140).graphicsLayer { translationX = 130f; rotationZ = 10f }) {
            Native("movedNative", Modifier.fillMaxSize().testTag("mount-movedNative"))
        }
    }

    @Composable
    private fun Native(name: String, modifier: Modifier) {
        AndroidView(
            factory = { context ->
                TextView(context).apply {
                    text = name
                    setOnClickListener { record(name) }
                }
            },
            modifier = modifier,
        )
    }

    @Composable
    private fun Scroll() {
        val scroll = rememberScrollState()
        val scope = rememberCoroutineScope()
        BasicText("Scroll", area(0, 180, 420, 140).clickable {
            scope.launch { scroll.scrollTo(300); record("scroll") }
        })
        Column(area(0, 400, 800, 350).verticalScroll(scroll)) {
            for (row in 0..3) {
                BasicText("Item$row", area(0, 0, 800, 300).clickable { record("item$row") })
            }
        }
        Layout(content = { BasicText("Unplaced") }) { children, constraints ->
            children.single().measure(constraints)
            layout(0, 0) {}
        }
    }

    @Composable
    private fun SwipeList(embedded: Boolean) {
        Column(area(100, 400, 800, 900).testTag("SwipeList").verticalScroll(rememberScrollState())) {
            repeat(4) { row ->
                val size = area(0, 0, 800, 300)
                if (embedded) {
                    AndroidView(factory = { swipeRow(it, row, ::record) }, modifier = size)
                } else {
                    BasicText("Row$row", size.pointerInput(row) {
                        detectTapGestures(
                            onPress = { if (!tryAwaitRelease()) record("cancel$row") },
                            onTap = { record("tap$row") },
                            onLongPress = { record("long$row") },
                        )
                    }.pointerInput(row) {
                        detectHorizontalDragGestures(onDragEnd = { record("drag$row") }) { change, _ ->
                            change.consume()
                        }
                    })
                }
            }
        }
    }

    @Composable
    private fun Editor() {
        val search = remember { mutableStateOf(TextFieldValue()) }
        for ((name, y, action) in listOf(
            Triple("Search", 175, ImeAction.Search),
            Triple("Next", 500, ImeAction.Next),
            Triple("Done", 670, ImeAction.Done),
            Triple("Multiline", 840, ImeAction.None),
        )) {
            val state = if (action == ImeAction.Search) search else remember { mutableStateOf(TextFieldValue()) }
            fun submit(id: ImeAction) = record("submit $name $id ${JSONObject.quote(state.value.text)}")
            TextField(
                value = state.value,
                onValueChange = {
                    if (it.text != state.value.text) record("change $name ${JSONObject.quote(it.text)}")
                    state.value = it
                },
                modifier = area(0, y, 860, 160).testTag(name).onFocusChanged { if (it.isFocused) record("focus $name") },
                placeholder = { BasicText(name) },
                singleLine = action != ImeAction.None,
                keyboardOptions = KeyboardOptions(imeAction = action),
                keyboardActions = KeyboardActions(
                    onSearch = { submit(ImeAction.Search) },
                    onNext = { submit(ImeAction.Next); defaultKeyboardAction(ImeAction.Next) },
                    onDone = { submit(ImeAction.Done) },
                ),
            )
        }
        listOf("A|", "A🙂", "中A🙂").forEachIndexed { index, label ->
            Button(onClick = {
                val value = search.value
                val start = value.text.indexOf(label.removeSuffix("|"))
                if (start < 0) return@Button
                val range = if (label == "A|") TextRange(start + 1) else TextRange(start, start + label.length)
                search.value = value.copy(selection = range)
                record("selection ${range.start} ${range.end}")
            }, modifier = area(index * 280, 355, 250, 120)) {
                BasicText(label)
            }
        }
    }

    @Composable
    private fun Keyboard() {
        var text by remember { mutableStateOf("") }
        BasicTextField(text, { text = it }, area(0, 240, 650, 150).testTag("editor"))
        val top = (text.toIntOrNull() ?: 700) - 5
        LazyColumn(area(0, top, 800, 380), state = rememberLazyListState(115)) {
            items(150) { index ->
                BasicText("row$index", area(0, 0, 800, 131).clickable { record("row$index") })
            }
        }
    }

    private companion object {
        const val TAG = "ComposeTap"
    }
}
