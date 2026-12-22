package io.github.mimichunterz.mobileuse.flutter

import io.flutter.embedding.engine.plugins.FlutterPlugin

class MobileUsePlugin : FlutterPlugin {
    internal val bridge = MobileUseBridge()

    override fun onAttachedToEngine(binding: FlutterPlugin.FlutterPluginBinding) = bridge.onAttachedToEngine(binding)

    override fun onDetachedFromEngine(binding: FlutterPlugin.FlutterPluginBinding) = bridge.onDetachedFromEngine(binding)
}
