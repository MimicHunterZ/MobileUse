#if CHECK_STARTUP
import UIKit
#if SWIFTUI || MIXED
import SwiftUI

@MainActor
private protocol DebugHost {
    func _viewDebugData() -> [_ViewDebug.Data]
}

extension _UIHostingView: DebugHost {}

@MainActor
private func countRoots(_ view: UIView) -> Int {
    let own = (view as? any DebugHost)?._viewDebugData().count ?? 0
    return view.subviews.reduce(own) { $0 + countRoots($1) }
}
#endif

@MainActor
@_cdecl("recordedRoots")
func recordedRoots() -> Int32 {
    #if SWIFTUI
    let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
    return Int32(windows.reduce(0) { $0 + countRoots($1) })
    #elseif MIXED
    guard let window = (UIApplication.shared.delegate as? Host)?.window else { return 0 }
    return Int32(countRoots(window))
    #else
    return 0
    #endif
}
#endif
