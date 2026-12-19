package io.github.mimichunterz.mobileuse.demo.debug

import android.app.Activity
import android.os.Bundle
import android.widget.LinearLayout
import android.widget.TextView
import io.github.mimichunterz.mobileuse.demo.R

class LocateFixtureActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val root = layoutInflater.inflate(R.layout.locate_fixture, null) as LinearLayout
        root.addView(TextView(this).apply {
            id = R.id.locate_xml_label
            text = "Created in Kotlin"
        })
        setContentView(root)
    }
}
