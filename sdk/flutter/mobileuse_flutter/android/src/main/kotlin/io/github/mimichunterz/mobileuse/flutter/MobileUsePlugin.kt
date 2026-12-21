package io.github.mimichunterz.mobileuse.flutter

import io.flutter.embedding.engine.plugins.FlutterPlugin
import io.flutter.plugin.common.MethodChannel
import java.util.concurrent.CopyOnWriteArrayList

class MobileUsePlugin : FlutterPlugin, FlutterEvalChannel {
    private var channel: MethodChannel? = null
    override var ready = false
        private set

    override fun onAttachedToEngine(binding: FlutterPlugin.FlutterPluginBinding) {
        channel = MethodChannel(binding.binaryMessenger, CHANNEL).apply {
            setMethodCallHandler { call, result ->
                if (call.method != READY) return@setMethodCallHandler result.notImplemented()
                ready = true
                result.success(null)
            }
        }
        attached.addIfAbsent(this)
    }

    override fun onDetachedFromEngine(binding: FlutterPlugin.FlutterPluginBinding) {
        attached.remove(this)
        channel?.setMethodCallHandler(null)
        channel = null
        ready = false
    }

    override fun invoke(method: String, arguments: Any?, result: MethodChannel.Result) {
        val current = channel
        if (current == null) {
            result.error("NOT_FOUND", "Flutter plugin channel is detached", null)
            return
        }
        current.invokeMethod(method, arguments, result)
    }

    internal companion object {
        const val CHANNEL = "io.github.mimichunterz.mobileuse/tree"
        const val READY = "ready"
        private val attached = CopyOnWriteArrayList<MobileUsePlugin>()

        internal fun activePlugins(): List<MobileUsePlugin> =
            attached.filter { it.channel != null }
    }
}
