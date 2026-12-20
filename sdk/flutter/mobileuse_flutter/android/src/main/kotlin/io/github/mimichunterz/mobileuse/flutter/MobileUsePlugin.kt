package io.github.mimichunterz.mobileuse.flutter

import io.flutter.embedding.engine.plugins.FlutterPlugin
import io.flutter.plugin.common.MethodChannel

class MobileUsePlugin : FlutterPlugin {
    private var channel: MethodChannel? = null
    internal var ready = false
        private set

    override fun onAttachedToEngine(binding: FlutterPlugin.FlutterPluginBinding) {
        channel = MethodChannel(binding.binaryMessenger, CHANNEL).apply {
            setMethodCallHandler { call, result ->
                if (call.method != READY) return@setMethodCallHandler result.notImplemented()
                ready = true
                result.success(null)
            }
        }
    }

    override fun onDetachedFromEngine(binding: FlutterPlugin.FlutterPluginBinding) {
        channel?.setMethodCallHandler(null)
        channel = null
        ready = false
    }

    internal companion object {
        const val CHANNEL = "io.github.mimichunterz.mobileuse/tree"
        const val READY = "ready"
    }
}
