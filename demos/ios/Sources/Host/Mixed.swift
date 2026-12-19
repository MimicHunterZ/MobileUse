#if MIXED || DEMO
import SwiftUI
import UIKit

@MainActor
func addMixedHosts(to root: UIViewController) {
    if ProcessInfo.processInfo.environment["LAYOUT_SAMPLE"] == "1" {
        return addLayoutHost(to: root)
    }
    let width = root.view.bounds.width
    embed(ControlsPanel(), in: root, frame: CGRect(x: 0, y: 70, width: width, height: 340))
    embed(LayersPanel(), in: root, frame: CGRect(x: 0, y: 470, width: width, height: 280))
}

@MainActor
private func embed(_ content: some View, in root: UIViewController, frame: CGRect) {
    let child = UIHostingController(rootView: content)
    root.addChild(child)
    child.view.frame = frame
    root.view.addSubview(child.view)
    child.didMove(toParent: root)
}

private struct NativeTitle: UIViewRepresentable {
    let title: String

    func makeUIView(context: Context) -> UILabel {
        let label = UILabel()
        label.text = title
        return label
    }

    func updateUIView(_ label: UILabel, context: Context) {}
}

@MainActor private var callbacks: [String] = [] {
    didSet { saveCallbacks(callbacks) }
}

private struct Panel: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> UIViewController {
        let panel = UIViewController()
        panel.view.accessibilityIdentifier = "panel"
        let inner = Button { callbacks.append("inner") } label: {
            NativeTitle(title: "Inner title").frame(width: 160, height: 30)
        }.accessibilityIdentifier("inner")
        embed(inner, in: panel, frame: CGRect(x: 0, y: 0, width: 200, height: 60))
        let favorite = UIButton(type: .system, primaryAction: UIAction(title: "Star") { _ in callbacks.append("star") })
        favorite.accessibilityIdentifier = "star"
        favorite.frame = CGRect(x: 155, y: 0, width: 45, height: 30)
        panel.view.addSubview(favorite)
        return panel
    }

    func updateUIViewController(_ controller: UIViewController, context: Context) {}
}

@MainActor
private final class Edits: ObservableObject {
    @Published var name = "Draft"
    @Published var active = false
    private let changes = DispatchSource.makeSignalSource(signal: SIGUSR1, queue: .main)

    init() {
        signal(SIGUSR1, SIG_IGN)
        changes.setEventHandler { [weak self] in
            guard let self else { return }
            active.toggle()
            name = active ? "Edited" : "Draft"
        }
        changes.resume()
    }
}

private struct ControlsPanel: View {
    @StateObject private var edits = Edits()

    var body: some View {
        VStack {
            TextField("Name", text: $edits.name).accessibilityIdentifier("name")
            Toggle("Available", isOn: $edits.active).accessibilityIdentifier("enabled")
            ScrollView {
                VStack {
                    NativeTitle(title: "Scroll title").frame(width: 160, height: 30)
                    Text("End").frame(height: 180)
                }
            }.frame(width: 230, height: 72).accessibilityIdentifier("list")
            Button { callbacks.append("outer") } label: {
                Panel().frame(width: 200, height: 60)
            }.accessibilityIdentifier("outer")
        }.padding()
    }
}

private struct LayersPanel: View {
    var body: some View {
        VStack {
            ZStack {
                NativeTitle(title: "Raised").frame(width: 160, height: 30)
                    .zIndex(2).accessibilityIdentifier("raised")
                NativeTitle(title: "Lower").frame(width: 160, height: 30)
                    .accessibilityIdentifier("lower")
            }
            ZStack {
                NativeTitle(title: "First").frame(width: 160, height: 30)
                NativeTitle(title: "Second").frame(width: 160, height: 30)
            }.accessibilityIdentifier("ambiguous")
            ZStack {
                NativeTitle(title: "Back").frame(width: 160, height: 30).accessibilityIdentifier("back")
                NativeTitle(title: "Front").frame(width: 160, height: 30).accessibilityIdentifier("front")
            }.overlay {
                NativeTitle(title: "Extra").frame(width: 160, height: 30).accessibilityIdentifier("extra")
            }
        }
    }
}
#endif
