package io.github.mimichunterz.mobileuse.flutter

import io.flutter.embedding.engine.FlutterEngine
import io.flutter.embedding.engine.plugins.FlutterPlugin
import io.flutter.plugin.common.MethodChannel
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import java.util.concurrent.CopyOnWriteArrayList

public class MobileUseFlutter(owner: FlutterPlugin) : FlutterPlugin by MobileUseBridge(owner)

internal class MobileUseBridge(private val owner: FlutterPlugin) : FlutterPlugin, FlutterEvalChannel {
    @Volatile
    private var channel: MethodChannel? = null
    @Volatile
    override var ready = false
        private set

    override fun onAttachedToEngine(binding: FlutterPlugin.FlutterPluginBinding) {
        channel = MethodChannel(binding.binaryMessenger, FlutterSnapshotPayload.CHANNEL).apply {
            setMethodCallHandler { call, result ->
                if (call.method != FlutterSnapshotPayload.READY) return@setMethodCallHandler result.notImplemented()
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

    override fun invoke(call: FlutterEvalCall<*>, result: MethodChannel.Result?) {
        val current = channel
        if (current == null) {
            result?.error(ErrorCode.NOT_FOUND.wireValue, "Flutter plugin channel is detached", null)
            return
        }
        current.invokeMethod(call.method, call.payload, result)
    }

    internal companion object {
        private val attached = CopyOnWriteArrayList<MobileUseBridge>()

        // The registry holds the Git entry, not its delegate. Match that exact instance.
        internal fun forEngine(engine: FlutterEngine): MobileUseBridge? =
            attached.firstOrNull { engine.plugins.get(it.owner.javaClass) === it.owner }

        internal fun activePlugins(): List<MobileUseBridge> =
            attached.filter { it.channel != null }
    }
}
