package io.github.mimichunterz.mobileuse.flutter

import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import io.github.mimichunterz.mobileuse.core.MobileUseException
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.JsonArray
import io.github.mimichunterz.mobileuse.protocol.JsonCodec
import io.github.mimichunterz.mobileuse.protocol.RawNode

internal fun sendTreeRequest(
    engine: FlutterEngine,
    onResult: (Result<String>) -> Unit,
) {
    val plugin = engine.plugins.get(MobileUsePlugin::class.java) as? MobileUsePlugin
    if (plugin != null && !plugin.ready) {
        throw MobileUseException(ErrorCode.NOT_FOUND, "Flutter snapshot channel not ready")
    }
    val channel = MethodChannel(engine.dartExecutor.binaryMessenger, MobileUsePlugin.CHANNEL)
    channel.invokeMethod("snapshot", null, object : MethodChannel.Result {
        override fun success(result: Any?) {
            if (result is String) onResult(Result.success(result))
            else error("decode", "Invalid Flutter snapshot", null)
        }

        override fun error(code: String, message: String?, details: Any?) {
            onResult(Result.failure(IllegalStateException("Flutter $code: $message")))
        }

        override fun notImplemented() = error("missing", "Flutter snapshot channel unavailable", null)
    })
}

internal fun decodeTree(json: String): List<RawNode> =
    (JsonCodec.parse(json) as JsonArray).items.map(RawNode::fromJson)
