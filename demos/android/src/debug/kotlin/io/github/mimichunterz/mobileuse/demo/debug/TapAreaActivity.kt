package io.github.mimichunterz.mobileuse.demo.debug

import android.app.Activity
import android.app.Dialog
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.text.InputFilter
import android.util.Log
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.PopupWindow
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.widget.doAfterTextChanged
import io.github.mimichunterz.mobileuse.demo.AccessibleChartView
import org.json.JSONObject

class TapAreaActivity : Activity() {
    private lateinit var content: FrameLayout
    private val calls by lazy { TextView(this).apply { text = "Calls" } }

    @Suppress("DEPRECATION")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            window.setDecorFitsSystemWindows(false)
        } else {
            window.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_LAYOUT_STABLE or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
        }
        content = FrameLayout(this)
        setContentView(content)
        content.place(calls, 0, 160, 1000, 75)
        when (intent.getStringExtra("scene")) {
            "overflow" -> {
                content.place(button("under"), 100, 300, 200, 300)
                val parent = FrameLayout(this).apply { clipChildren = false }
                content.place(parent, 100, 300, 500, 100)
                parent.place(AccessibleChartView(this, listOf("bar" to 50)), 250, 160, 200, 100)
                parent.place(button("partial"), 0, 50, 200, 100)
                parent.place(button("outside"), 0, 160, 200, 100)
            }
            "swipe" -> {
                val rows = FrameLayout(this)
                repeat(4) { row ->
                    rows.place(swipeRow(this, row, ::record), 0, row * 300, 800, 300)
                }
                val list = ScrollView(this).apply {
                    contentDescription = "SwipeList"
                    addView(rows, ViewGroup.LayoutParams(800, 1200))
                }
                content.place(list, 100, 400, 800, 900)
            }
            "navigation" -> navigation()
            "windows" -> windows()
            "keyboard" -> keyboard()
            "editor" -> editor()
            "keys" -> {
                val field = EditText(this).apply {
                    isSingleLine = true
                    showSoftInputOnFocus = false
                    setText("Draft")
                    setSelection(length())
                    setOnEditorActionListener { _, _, event ->
                        if (event?.action == android.view.KeyEvent.ACTION_DOWN) record("submit:$text")
                        true
                    }
                }
                content.place(field, 0, 260, 600, 150)
                field.requestFocus()
            }
            "controls" -> controls()
            else -> areas()
        }
    }

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        if (event.actionMasked == MotionEvent.ACTION_DOWN) Log.i(TAG, "down ${event.rawX} ${event.rawY}")
        return super.dispatchTouchEvent(event)
    }

    private fun record(name: String) {
        calls.append(" $name")
        Log.i(TAG, "call $name")
    }

    private fun FrameLayout.place(view: View, x: Int, y: Int, w: Int, h: Int) {
        addView(view, FrameLayout.LayoutParams(w, h).apply { leftMargin = x; topMargin = y })
    }

    private fun button(name: String, action: () -> Unit = {}): TextView =
        TextView(this).apply {
            text = name
            gravity = Gravity.CENTER
            setBackgroundColor(0xffdceeff.toInt())
            setOnClickListener { record(name); action() }
        }

    private fun cover(x: Int, y: Int, w: Int, h: Int): View =
        View(this).apply {
            setBackgroundColor(Color.DKGRAY)
            setOnClickListener { record("cover") }
            content.place(this, x, y, w, h)
        }

    private fun areas() {
        content.place(button("under"), 0, 0, 900, 150)
        cover(0, 0, 630, 150)
        content.place(button("split"), 0, 250, 900, 110)
        cover(220, 250, 420, 110)
        content.place(button("hole"), 0, 370, 900, 110)
        cover(0, 370, 200, 110)
        cover(320, 370, 580, 110)
        cover(200, 370, 120, 30)
        cover(200, 452, 120, 28)
        content.place(button("onePixel"), 0, 490, 900, 110)
        cover(0, 490, 899, 110).isEnabled = false
        content.place(button("union"), 0, 610, 900, 110)
        cover(0, 610, 500, 110)
        cover(500, 610, 400, 110).alpha = 0f
        content.place(button("listener"), 0, 730, 900, 110)
        val interceptor = View(this).apply {
            alpha = 0f
            setOnTouchListener { _, event ->
                if (event.actionMasked == MotionEvent.ACTION_DOWN) record("intercept")
                true
            }
        }
        content.place(interceptor, 0, 730, 700, 110)
        content.place(button("pass"), 0, 850, 900, 110)
        content.place(View(this).apply { setBackgroundColor(Color.RED) }, 0, 850, 900, 110)
        val card = FrameLayout(this).apply {
            contentDescription = "card"
            setOnClickListener { record("card") }
            place(button("favorite"), 0, 0, 600, 110)
        }
        content.place(card, 0, 970, 900, 110)
        content.place(button("uncertain"), 0, 1090, 900, 110)
        content.place(View(this).apply {
            setOnTouchListener { _, event ->
                if (event.actionMasked == MotionEvent.ACTION_DOWN) record("loading")
                true
            }
        }, 0, 1090, 900, 110)
        val rows = FrameLayout(this)
        val scroll = ScrollView(this)
        scroll.addView(rows, ViewGroup.LayoutParams(900, 950))
        rows.place(button("rotated").apply { rotation = 25f }, 240, 460, 420, 110)
        content.place(scroll, 0, 1220, 900, 240)
        cover(0, 1220, 610, 240)
        content.place(button("scroll") { scroll.scrollTo(0, 410) }, 0, 1480, 350, 100)
        content.place(button("disabled").apply { isEnabled = false }, 400, 1480, 400, 100)
    }

    private fun navigation() {
        val item = FrameLayout(this).apply {
            place(ImageView(context).apply {
                setImageResource(android.R.drawable.ic_menu_view)
                contentDescription = "homeIcon"
            }, 120, 0, 80, 80)
            place(TextView(context).apply { text = "首页" }, 80, 80, 160, 80)
            place(View(context).apply {
                alpha = 0f
                setOnClickListener { record("home") }
            }, 0, 0, 320, 160)
        }
        content.place(item, 0, 300, 320, 160)
        val parent = FrameLayout(this).apply {
            setOnClickListener { record("parent") }
            place(TextView(context).apply { text = "消息" }, 80, 80, 160, 80)
        }
        content.place(parent, 340, 300, 320, 160)
        content.place(button("clipped"), 0, 0, 900, 150)
        cover(0, 0, 900, 150)
    }

    private fun controls() {
        content.place(button("menu"), 550, 210, 354, 106)
        content.place(button("drawer"), 450, 205, 400, 140)
        val y = resources.displayMetrics.heightPixels.coerceAtMost(2400) - 164
        content.place(button("title"), 0, y - 90, 606, 180)
        content.isFocusableInTouchMode = true
        content.requestFocus()
        val search = EditText(this).apply {
            hint = "Search"
            showSoftInputOnFocus = false
            setOnFocusChangeListener { _, focused -> if (focused) record("search") }
        }
        content.place(search, 0, y - 30, 740, 120)
    }

    private fun editor() {
        content.isFocusableInTouchMode = true
        content.requestFocus()
        fun field(name: String, y: Int, action: Int) = EditText(this).apply {
            hint = name
            isSingleLine = action != EditorInfo.IME_ACTION_NONE
            imeOptions = action
            setOnFocusChangeListener { _, focused -> if (focused) record("focus $name") }
            doAfterTextChanged { record("change $name ${JSONObject.quote(it.toString())}") }
            setOnEditorActionListener { view, id, _ ->
                record("submit $name $id ${JSONObject.quote(view.text.toString())}")
                id != EditorInfo.IME_ACTION_NEXT
            }
            content.place(this, 0, y, 860, 125)
        }
        val search = field("Search", 250, EditorInfo.IME_ACTION_SEARCH)
        listOf("A|", "A🙂", "中A🙂").forEachIndexed { index, label ->
            content.place(button(label) {
                val start = search.text.indexOf(label.removeSuffix("|"))
                if (start < 0) return@button
                if (label == "A|") search.setSelection(start + 1) else search.setSelection(start, start + label.length)
                record("selection ${search.selectionStart} ${search.selectionEnd}")
            }, index * 280, 385, 250, 110)
        }
        field("Next", 510, EditorInfo.IME_ACTION_NEXT)
        field("Done", 645, EditorInfo.IME_ACTION_DONE).filters = arrayOf(
            InputFilter { _, start, end, dest, from, to ->
                if (start == end && from == 0 && to == dest.length) dest.toString() else null
            },
        )
        field("Multiline", 780, EditorInfo.IME_ACTION_NONE)
        field("Custom", 915, EditorInfo.IME_ACTION_DONE).setImeActionLabel("Submit", 42)
    }

    private fun windows() {
        content.place(button("base"), 0, 500, 1000, 260)
        content.place(button("openDialog") {
            val dialog = Dialog(this)
            val target = button("dialog") { dialog.dismiss() }
            target.setOnTouchListener { _, event ->
                Log.i(TAG, "dialog ${event.actionMasked} ${event.x} ${event.y} ${event.rawX} ${event.rawY}")
                false
            }
            dialog.setContentView(target, ViewGroup.LayoutParams(500, 240))
            dialog.show()
        }, 0, 270, 420, 130)
        content.place(button("openPopup") {
            val popup = PopupWindow(this)
            popup.contentView = button("popup") { popup.dismiss() }
            popup.setTouchInterceptor { _, event ->
                Log.i(TAG, "popup ${event.actionMasked} ${event.x} ${event.y} ${event.rawX} ${event.rawY}")
                false
            }
            popup.width = 640
            popup.height = 260
            popup.isFocusable = false
            popup.showAtLocation(content, Gravity.TOP or Gravity.LEFT, 0, 500)
        }, 450, 270, 440, 130)
    }

    private fun keyboard() {
        val strip = button("strip")
        val lower = button("lower")
        val input = object : EditText(this) {
            override fun onTextChanged(text: CharSequence?, start: Int, before: Int, count: Int) {
                super.onTextChanged(text, start, before, count)
                val edge = text?.toString()?.toIntOrNull() ?: return
                strip.y = edge - 5f
                lower.y = edge + 130f
            }
        }
        input.hint = "Input"
        content.place(input, 0, 260, 600, 150)
        content.place(strip, 0, 580, 760, 120)
        content.place(lower, 0, 740, 760, 120)
        content.place(button("openIme") {
            input.requestFocus()
            getSystemService(InputMethodManager::class.java).showSoftInput(input, 0)
        }, 0, 420, 400, 130)
    }

    private companion object {
        const val TAG = "TapCase"
    }
}
