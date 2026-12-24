#if DEBUG && os(iOS) && targetEnvironment(simulator)
#if !MOBILEUSE_SINGLE_MODULE
import MobileUseCore
import MobileUseProtocol
#endif
import SwiftUI
import UIKit

private struct SourceKey: EnvironmentKey {
    static let defaultValue: SwiftUICallSite? = nil
}

extension EnvironmentValues {
    var mobileUseSource: SwiftUICallSite? {
        get { self[SourceKey.self] }
        set { self[SourceKey.self] = newValue }
    }
}

public extension MobileUseUIKit {
    static func markSource<Content: View>(
        _ content: Content, file: String, line: Int, column: Int, call: String
    ) -> some View {
        let source = SwiftUICallSite(file: file, line: line, column: column, call: call)
        return content.environment(\.mobileUseSource, source)
    }

    // SwiftSyntax also sees non-view expressions in callbacks. Let the type checker distinguish them.
    @discardableResult
    static func markSource<Value>(
        _ value: Value, file: String, line: Int, column: Int, call: String
    ) -> Value {
        value
    }
}

@MainActor private var sourceKey: UInt8 = 0

extension UIView {
    @objc dynamic var mobileUseInterfaceBuilderSource: String? {
        get { objc_getAssociatedObject(self, &sourceKey) as? String }
        set { objc_setAssociatedObject(self, &sourceKey, newValue, .OBJC_ASSOCIATION_COPY_NONATOMIC) }
    }
}

extension MobileUseUIKit {
    @MainActor
    static func locate(_ object: AnyObject?) throws -> UiLocateResult {
        guard UIApplication.shared.applicationState == .active else {
            throw CaptureError(.appNotForeground, "App is not active")
        }
        guard let object else { throw CaptureError(.staleRef, "Object released") }
        if let handle = object as? any NodeHandle, !handle.isAlive {
            throw CaptureError(.notHittable, "Node detached")
        }
        if let handle = object as? any SourceLocatedHandle {
            return try handle.locate()
        }
        guard let view = object as? UIView else {
            return .unavailable(.init(reason: "No recorded source for this node"))
        }
        if let mark = view.mobileUseInterfaceBuilderSource {
            let fields = mark.split(separator: ":", maxSplits: 2, omittingEmptySubsequences: false)
            guard fields.count == 3, let line = Int(fields[0]), line > 0, !fields[1].isEmpty,
                  fields[2].range(of: #"\A(?:(?!\.{1,2}/)[^/\\\x00-\x1f]+/)*[^/\\\x00-\x1f]+\.(?:storyboard|xib)\z"#,
                                  options: .regularExpression) != nil else {
                return .unavailable(.init(reason: "Invalid Interface Builder source marker"))
            }
            return .interfaceBuilder(.init(sourcePath: String(fields[2]), line: line, objectId: String(fields[1])))
        }
        #if targetEnvironment(simulator)
        let addresses = MobileUseCore.creationStack(view)
        if !addresses.isEmpty { return .uiKitStack(.init(addresses: addresses)) }
        #endif
        return .unavailable(.init(reason: "No Interface Builder marker or recorded UIKit creation stack"))
    }
}
#endif
