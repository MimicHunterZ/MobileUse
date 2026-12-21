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
    static func activePlugins() -> [any FlutterEvalChannel] {
        activeBoxes.removeAll { $0.value == nil || $0.value?.channel == nil }
        return activeBoxes.compactMap(\.value)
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

    private(set) var channel: FlutterMethodChannel?
    private(set) var ready = false

    public static func register(with registrar: FlutterPluginRegistrar) {
        MobileUseFlutterInstallPlatformViewTracking()
        let instance = MobileUsePlugin()
        let channel = FlutterMethodChannel(name: FlutterSnapshotPayload.channel, binaryMessenger: registrar.messenger())
        instance.channel = channel
        registrar.addMethodCallDelegate(instance, channel: channel)
        registrar.publish(instance)
        MainActor.assumeIsolated {
            registerActive(instance)
            MobileUseUIKit.registerProvider(FlutterProvider.shared)
            MobileUseSDK.registerFlutterEvalService(IosFlutterEvalService { activePlugins() })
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
extension MobileUsePlugin: FlutterEvalChannel {
    @MainActor
    func invoke(
        _ method: String,
        arguments: String,
        completion: @escaping @Sendable (FlutterChannelReply) -> Void
    ) {
        guard let channel else {
            completion(.notImplemented)
            return
        }
        channel.invokeMethod(method, arguments: arguments) { reply in
            if let payload = reply as? String {
                completion(.string(payload))
            } else if let error = reply as? FlutterError {
                completion(.error(code: error.code, message: error.message))
            } else if let object = reply as? NSObject, object === (FlutterMethodNotImplemented as AnyObject) {
                completion(.notImplemented)
            } else {
                completion(.invalid)
            }
        }
    }
}
#endif
