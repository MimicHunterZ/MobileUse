#if MIXED || DEMO || LOCATE
import SwiftUI
import UIKit

@MainActor
func addLayoutHost(to root: UIViewController) {
    let changes = LayoutChanges()
    let child = UIHostingController(rootView: LayoutSample(changes: changes))
    root.addChild(child)
    child.view.frame = CGRect(x: 44, y: 84, width: 300, height: 572)
    root.view.addSubview(child.view)
    child.didMove(toParent: root)
    changes.host = child.view
}

@MainActor
private final class LayoutChanges: ObservableObject {
    weak var host: UIView?
    @Published var scrolled = false
    private let changes = DispatchSource.makeSignalSource(signal: SIGUSR1, queue: .main)

    init() {
        signal(SIGUSR1, SIG_IGN)
        changes.setEventHandler { [weak self] in
            guard let self else { return }
            if scrolled {
                host?.transform = CGAffineTransform(rotationAngle: .pi / 36).scaledBy(x: 0.75, y: 1)
            } else {
                scrolled = true
            }
        }
        changes.resume()
    }
}

private struct Marker: UIViewRepresentable {
    let title: String
    let color: UIColor

    func makeUIView(context: Context) -> UILabel {
        let label = UILabel()
        label.text = title
        label.textColor = .white
        label.backgroundColor = color
        return label
    }

    func updateUIView(_ label: UILabel, context: Context) {}
}

private struct LayoutSample: View {
    let changes: LayoutChanges

    var body: some View {
        VStack(spacing: 14) {
            Button {} label: {
                Text("Submit").foregroundColor(Color(red: 1, green: 0, blue: 0))
            }.frame(width: 224, height: 48).accessibilityIdentifier("submit")
            HStack(spacing: 40) {
                Text("Duplicate").bold()
                Text("Duplicate").italic()
            }
            Marker(title: "Native", color: .blue).frame(width: 160, height: 36)
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(spacing: 0) {
                        Text("Top").frame(height: 64)
                        Marker(title: "Partial", color: .green).frame(width: 240, height: 70)
                        Text("Clipped").frame(height: 64)
                        Text("Bottom").frame(height: 64).id(1)
                        Marker(title: "Tail", color: .magenta).frame(width: 210, height: 48)
                    }
                }
                .frame(height: 100).accessibilityIdentifier("viewport")
                .onReceive(changes.$scrolled) { moved in
                    if moved { proxy.scrollTo(1, anchor: .top) }
                }
            }
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(spacing: 0) {
                        ForEach(0..<50, id: \.self) { index in
                            Text(verbatim: "Row \(index)").frame(height: 48).id(index)
                        }
                    }
                }
                .frame(height: 240).accessibilityIdentifier("lazy")
                .onReceive(changes.$scrolled) { moved in
                    if moved { proxy.scrollTo(10, anchor: .top) }
                }
            }
        }
    }
}
#endif
