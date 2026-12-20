#if LOCATE
import SwiftUI
import UIKit

private struct SwitchingView: View {
    @State private var flipped = false

    var body: some View {
        VStack(spacing: 20) {
            Button("Flip") { Task { flipped.toggle() } }
            if flipped {
                Text("Same")
            } else {
                Text("Same")
            }
            ForEach(flipped ? [2, 1] : [1, 2], id: \.self) { number in
                Text("Row \(number)")
            }
            caption()
        }
    }

    #if DEBUG
    @SwiftUI.ViewBuilder
    #endif
    private func caption() -> some View {
        Text("Qualified builder")
    }
}

@MainActor
func locatePage() -> UIViewController? {
    switch UserDefaults.standard.string(forKey: "page") {
    case "xml":
        let root = UIStoryboard(name: "Main", bundle: nil).instantiateInitialViewController()!
        precondition(root.view.viewWithTag(91)?.layer.cornerRadius == 4)
        let nib = UINib(nibName: "Card", bundle: nil)
        for y in [300, 440] {
            let card = nib.instantiate(withOwner: nil).first as! UIView
            card.frame.origin = CGPoint(x: 20, y: y)
            root.view.addSubview(card)
        }
        let other = UILabel(frame: CGRect(x: 20, y: 600, width: 100, height: 40))
        other.text = "Same"
        root.view.addSubview(other)
        let invalid = UILabel(frame: CGRect(x: 20, y: 650, width: 100, height: 40))
        invalid.text = "Invalid"
        invalid.setValue("1:id:../Card.xib", forKey: "mobileUseInterfaceBuilderSource")
        root.view.addSubview(invalid)
        return root
    case "layout":
        let root = UIViewController()
        addLayoutHost(to: root)
        return root
    case "identity": return UIHostingController(rootView: IdentitySample())
    case "switch": return UIHostingController(rootView: SwitchingView())
    case "buttons": return UIHostingController(rootView: SwiftUISample())
    default: return nil
    }
}
#elseif LOCATESCENE
import SwiftUI

@main
struct LocateScene: App {
    var body: some Scene {
        WindowGroup {
            Text("Window content")
                #if DEBUG
                .foregroundColor(.blue)
                #endif /* Keep this comment across lines to catch
                          insertions inside trailing comments. */
        }
    }
}
#endif
