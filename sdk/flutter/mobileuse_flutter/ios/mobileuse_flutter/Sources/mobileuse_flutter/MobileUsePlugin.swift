@preconcurrency import Flutter
import UIKit
#if DEBUG && os(iOS) && targetEnvironment(simulator) && !MOBILEUSE_SINGLE_MODULE
import MobileUse
import MobileUseFlutterObjC
#endif

@objc(MobileUsePlugin)
public final class MobileUsePlugin: NSObject, FlutterPlugin {
    #if DEBUG && os(iOS) && targetEnvironment(simulator)
    static let pluginKey = "MobileUsePlugin"

    @MainActor
    private final class WeakPluginBox {
        weak var value: MobileUsePlugin?

        init(_ value: MobileUsePlugin) {
            self.value = value
        }
    }

    @MainActor
    private static var activeBoxes: [WeakPluginBox] = []
    @MainActor
    private static var registeredBridge = false

    @MainActor
    private static func activeEvalChannels() -> [FlutterEvalChannel] {
        activeBoxes.removeAll { $0.value == nil || $0.value?.channel == nil }
        return activeBoxes.compactMap { $0.value?.evalChannel }
    }

    @MainActor
    private static func registerActive(_ plugin: MobileUsePlugin) {
        activeBoxes.removeAll { $0.value == nil || $0.value === plugin }
        activeBoxes.append(WeakPluginBox(plugin))
    }

    @MainActor
    private static func unregisterActive(_ id: ObjectIdentifier) {
        activeBoxes.removeAll { box in
            guard let value = box.value else { return true }
            return ObjectIdentifier(value) == id
        }
    }

    private var channel: FlutterMethodChannel?
    private var ready = false

    public static func register(with registrar: FlutterPluginRegistrar) {
        MobileUseFlutterInstallPlatformViewTracking()
        let instance = MobileUsePlugin()
        let channel = FlutterMethodChannel(name: FlutterSnapshotPayload.channel, binaryMessenger: registrar.messenger())
        instance.channel = channel
        registrar.addMethodCallDelegate(instance, channel: channel)
        registrar.publish(instance)
        MainActor.assumeIsolated {
            registerActive(instance)
            if !registeredBridge {
                registeredBridge = true
                MobileUseUIKit.registerProvider(FlutterProvider.shared)
                MobileUseSDK.registerFlutterEvalService(IosFlutterEvalService { activeEvalChannels() })
            }
            MobileUseSDK.ensureStarted()
        }
    }

    public func handle(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
        guard call.method == FlutterSnapshotPayload.ready else {
            result(FlutterMethodNotImplemented)
            return
        }
        ready = true
        result(nil)
    }

    public func detachFromEngine(for registrar: FlutterPluginRegistrar) {
        channel?.setMethodCallHandler(nil)
        channel = nil
        ready = false
        let id = ObjectIdentifier(self)
        MainActor.assumeIsolated {
            Self.unregisterActive(id)
        }
    }
    #else
    public static func register(with registrar: FlutterPluginRegistrar) {}
    #endif
}

#if DEBUG && os(iOS) && targetEnvironment(simulator)
extension FlutterError: FlutterChannelError {}

extension FlutterChannelReply {
    init(rawReply: Any?) {
        self.init(rawReply: rawReply, notImplementedSentinel: FlutterMethodNotImplemented as AnyObject)
    }
}

extension MobileUsePlugin {
    @MainActor
    var evalChannel: FlutterEvalChannel {
        FlutterEvalChannel(ready: { self.ready }) { method, arguments, completion in
            guard let channel = self.channel else {
                completion?(.error(code: ErrorCode.notFound.rawValue, message: "Flutter plugin channel is detached"))
                return
            }
            guard let completion else {
                channel.invokeMethod(method, arguments: arguments)
                return
            }
            channel.invokeMethod(method, arguments: arguments) { reply in
                completion(FlutterChannelReply(rawReply: reply))
            }
        }
    }

    @MainActor
    static func snapshotRequest(on engine: FlutterEngine) throws -> (@escaping FlutterChannelReply.Completion) -> Void {
        let plugin = engine.valuePublished(byPlugin: pluginKey) as? MobileUsePlugin
        if let plugin, !plugin.ready {
            throw CaptureError(.notFound, "Flutter snapshot channel not ready")
        }
        let channel = plugin?.channel ?? FlutterMethodChannel(
            name: FlutterSnapshotPayload.channel,
            binaryMessenger: engine.binaryMessenger
        )
        return { completion in
            channel.invokeMethod(FlutterSnapshotPayload.method, arguments: FlutterSnapshotPayload.arguments) { reply in
                completion(FlutterChannelReply(rawReply: reply))
            }
        }
    }
}
#endif
