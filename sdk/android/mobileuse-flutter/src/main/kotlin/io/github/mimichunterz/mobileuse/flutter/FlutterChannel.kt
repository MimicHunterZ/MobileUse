package io.github.mimichunterz.mobileuse.flutter

import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import io.github.mimichunterz.mobileuse.protocol.JsonArray
import io.github.mimichunterz.mobileuse.protocol.JsonCodec
import io.github.mimichunterz.mobileuse.protocol.RawNode
import java.util.concurrent.CompletableFuture

internal fun requestTree(engine: FlutterEngine): CompletableFuture<List<RawNode>> {
    val reply = CompletableFuture<String>()
    val channel = MethodChannel(engine.dartExecutor.binaryMessenger, "io.github.mimichunterz.mobileuse/tree")
    channel.invokeMethod("snapshot", null, object : MethodChannel.Result {
        override fun success(result: Any?) {
            if (result is String) reply.complete(result)
            else error("decode", "Invalid Flutter snapshot", null)
        }

        override fun error(code: String, message: String?, details: Any?) {
            reply.completeExceptionally(IllegalStateException("Flutter $code: $message"))
        }

        override fun notImplemented() = error("missing", "Call installMobileUse() in this engine", null)
    })
    return reply.thenApplyAsync { json ->
        (JsonCodec.parse(json) as JsonArray).items.map(RawNode::fromJson)
    }
}
