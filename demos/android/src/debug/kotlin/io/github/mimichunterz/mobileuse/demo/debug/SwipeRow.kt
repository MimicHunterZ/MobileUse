package io.github.mimichunterz.mobileuse.demo.debug

import android.content.Context
import android.view.MotionEvent
import android.widget.TextView

internal fun swipeRow(context: Context, row: Int, record: (String) -> Unit) =
    object : TextView(context) {
        init {
            text = "Row$row"
            setOnClickListener { record("tap$row") }
        }

        override fun dispatchTouchEvent(event: MotionEvent): Boolean {
            if (event.actionMasked == MotionEvent.ACTION_CANCEL) record("cancel$row")
            return super.dispatchTouchEvent(event)
        }
    }
