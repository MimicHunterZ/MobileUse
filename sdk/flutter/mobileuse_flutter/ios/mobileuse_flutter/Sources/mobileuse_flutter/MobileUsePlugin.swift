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
    static let channelName = "io.github.mimichunterz.mobileuse/tree"

    private(set) var channel: FlutterMethodChannel?
    private(set) var ready = false

    public static func register(with registrar: FlutterPluginRegistrar) {
        MobileUseFlutterInstallPlatformViewTracking()
        let instance = MobileUsePlugin()
        let channel = FlutterMethodChannel(name: channelName, binaryMessenger: registrar.messenger())
        instance.channel = channel
        registrar.addMethodCallDelegate(instance, channel: channel)
        registrar.publish(instance)
        MainActor.assumeIsolated {
            MobileUseUIKit.registerProvider(FlutterProvider.shared)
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
    }
    #else
    public static func register(with registrar: FlutterPluginRegistrar) {}
    #endif
}
