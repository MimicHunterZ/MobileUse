package io.github.mimichunterz.mobileuse.demo.debug

import android.app.Activity
import android.os.Bundle
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView

class ReferenceTapActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            fitsSystemWindows = true
        }
        val log = TextView(this).apply { text = "Calls" }
        val stage = FrameLayout(this)
        stage.addView(Button(this).apply {
            text = "Behind"
            setOnClickListener { log.append(" behind") }
        })
        stage.addView(Button(this).apply {
            text = "Move"
            setOnClickListener {
                log.append(" move")
                translationX = width * 0.7f
                text = "Moved"
            }
        })
        content.addView(stage, LinearLayout.LayoutParams(-1, -2))
        val remove = Button(this).apply {
            text = "Remove"
            setOnClickListener {
                log.append(" remove")
                content.removeView(this)
                content.addView(Button(context).apply {
                    text = "Remove"
                    setOnClickListener { log.append(" replacement") }
                }, 1)
            }
        }
        content.addView(remove)
        for (name in listOf("First", "Second")) {
            content.addView(Button(this).apply {
                text = name
                setOnClickListener { log.append(" $name") }
            })
        }
        content.addView(Button(this).apply { text = "Empty" }, LinearLayout.LayoutParams(0, 0))
        content.addView(log)
        setContentView(content)
    }
}
