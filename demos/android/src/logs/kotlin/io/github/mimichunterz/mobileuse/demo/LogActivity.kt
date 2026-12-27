package io.github.mimichunterz.mobileuse.demo

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.os.Process
import android.util.Log
import android.view.KeyEvent
import android.widget.Button

class LogActivity : Activity() {
    private val token = "Console-${Process.myPid()}"

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Log.i("Login", "$token info")
        Log.w("Login", "$token warning")
        Log.e("Auth", "$token error\nsecond line")
        check(!getFileStreamPath("crash").delete()) { "$token startup failure" }
        setContentView(Button(this).apply {
            text = token
            setOnClickListener { Log.i("Login", "$token tap") }
        })
        if (intent.getBooleanExtra("worker", false)) {
            startActivity(Intent(this, WorkerActivity::class.java))
        }
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        if (keyCode != KeyEvent.KEYCODE_ENTER) return super.onKeyDown(keyCode, event)
        Log.i("Login", "$token enter")
        return true
    }
}

class WorkerActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Log.i("Worker", "Worker-${Process.myPid()}")
    }
}
