package dev.mobileuse.snapshot_demo

import android.content.Context
import android.os.Bundle
import android.view.View
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.android.FlutterView
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.embedding.engine.dart.DartExecutor
import io.flutter.plugin.common.MethodChannel
import io.flutter.plugin.common.StandardMessageCodec
import io.flutter.plugin.platform.PlatformView
import io.flutter.plugin.platform.PlatformViewFactory

class MainActivity : FlutterActivity() {
    private val scene get() = intent.getStringExtra("scene") ?: "menu"
    private var extraView: FlutterView? = null
    private val content get() = findViewById<FrameLayout>(android.R.id.content)

    override fun getDartEntrypointArgs(): List<String>? =
        if (scene == "remount") listOf(scene) else super.getDartEntrypointArgs()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (scene == "dual") {
            val half = resources.displayMetrics.heightPixels / 2
            content.getChildAt(0).layoutParams = FrameLayout.LayoutParams(-1, half)
            attachExtra("dual-B")
        }
        if (scene == "mixed-reverse") {
            val scale = resources.displayMetrics.density
            for (offset in listOf(-110, 0, 110)) {
                val width = if (offset == 0) 100 else 80
                val key = if (offset == 0) "cover" else "side"
                content.addView(android.widget.Button(this).apply {
                    text = key
                    translationX = offset * scale
                    setOnClickListener { record(key) }
                }, FrameLayout.LayoutParams((width * scale).toInt(), (80 * scale).toInt(), android.view.Gravity.CENTER))
            }
        }
        if (scene == "scaled") {
            content.getChildAt(0).apply {
                pivotX = 0f
                scaleX = 2f
            }
        }
        if (scene == "hybrid") {
            val offset = (72 * resources.displayMetrics.density).toInt()
            val host = content.getChildAt(0)
            host.layoutParams = FrameLayout.LayoutParams(-1, -1).apply { topMargin = offset }
            content.addView(TextView(this).apply {
                text = "    Android / Native host"
                gravity = android.view.Gravity.BOTTOM
                setBackgroundColor(0xffe0e7ff.toInt())
            }, FrameLayout.LayoutParams(-1, offset))
        }
    }

    override fun configureFlutterEngine(engine: FlutterEngine) {
        super.configureFlutterEngine(engine)
        register(engine, if (scene == "dual") "dual-A" else scene)
    }

    private fun attachExtra(page: String) {
        val engine = FlutterEngine(this)
        register(engine, page)
        engine.platformViewsControllerDelegator.attach(this, engine.renderer, engine.dartExecutor)
        val view = FlutterView(this)
        extraView = view
        content.addView(view, FrameLayout.LayoutParams(-1, -1).apply {
            topMargin = resources.displayMetrics.heightPixels / 2
        })
        view.attachToFlutterEngine(engine)
        engine.dartExecutor.executeDartEntrypoint(DartExecutor.DartEntrypoint.createDefault(), listOf(page))
        engine.lifecycleChannel.appIsResumed()
    }

    private fun detachExtra() {
        val view = extraView ?: return
        extraView = null
        val engine = view.attachedFlutterEngine
        content.removeView(view)
        view.detachFromFlutterEngine()
        engine?.platformViewsController?.detach()
        engine?.platformViewsController2?.detach()
        engine?.destroy()
    }

    override fun onDestroy() {
        detachExtra()
        super.onDestroy()
    }

    private fun record(key: String) {
        java.io.File(codeCacheDir, "taps-${android.os.Process.myPid()}").appendText("$key\n")
    }

    private fun register(engine: FlutterEngine, page: String) {
        engine.platformViewsController.registry.registerViewFactory("native", object : PlatformViewFactory(StandardMessageCodec.INSTANCE) {
            override fun create(context: Context, id: Int, args: Any?): PlatformView {
                val native = if (scene.startsWith("mixed-")) LinearLayout(context).apply {
                    orientation = LinearLayout.VERTICAL
                    for (key in listOf("A", "B", "C")) addView(android.widget.Button(context).apply {
                        text = key
                        setOnClickListener { record(key) }
                    }, LinearLayout.LayoutParams(-1, 0, 1f))
                } else if (args is String) LinearLayout(context).apply {
                    orientation = LinearLayout.VERTICAL
                    for (row in listOf("上", "下")) {
                        addView(TextView(context).apply {
                            text = "$args · $row"
                            gravity = android.view.Gravity.CENTER
                            setBackgroundColor(if (row == "上") 0xfffce7bc.toInt() else 0xffd6eaf8.toInt())
                        }, LinearLayout.LayoutParams(-1, 0, 1f))
                    }
                } else TextView(context).apply {
                    text = "Android TextView #$id" + if (scene == "dual") " $page" else ""
                    gravity = android.view.Gravity.CENTER
                    setBackgroundColor(0xfffce7bc.toInt())
                }
                return object : PlatformView {
                    override fun getView(): View = native
                    override fun dispose() {}
                }
            }
        })
        val channel = MethodChannel(engine.dartExecutor.binaryMessenger, "probe")
        channel.setMethodCallHandler { call, result ->
            when (call.method) {
                "scene" -> result.success(page)
                "open" -> {
                    startActivity(android.content.Intent(this, MainActivity::class.java)
                        .putExtra("scene", call.arguments as String))
                    result.success(null)
                }
                "remount" -> {
                    val host = content.getChildAt(0)
                    content.removeView(host)
                    content.addView(host, 0)
                    result.success(null)
                }
                "restart" -> {
                    detachExtra()
                    attachExtra("dual-C")
                    result.success(null)
                }
                else -> result.notImplemented()
            }
        }
    }
}
