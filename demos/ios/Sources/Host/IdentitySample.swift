#if LOCATE
import SwiftUI

struct IdentitySample: View {
    @State private var updated = false
    @State private var replaced = false
    @State private var present = true
    @State private var hits: [String] = []

    var body: some View {
        VStack(spacing: 16) {
            Button("Update") { updated.toggle() }.accessibilityIdentifier("update")
            Button("Replace") { replaced.toggle() }.accessibilityIdentifier("replace")
            Button("Toggle") { present.toggle() }.accessibilityIdentifier("toggle")
            Text(verbatim: hits.last.map { "Hit \($0)" } ?? "None")
            sample("stable").padding(.top, updated ? 40 : 0)
            sample("keyed").id(replaced)
            if replaced {
                sample("branch")
            } else {
                sample("branch")
            }
            ForEach(present ? [1] : [], id: \.self) { _ in
                sample("row")
            }
            Label("First", systemImage: "square")
            Label("Second", systemImage: "circle")
        }
    }

    private func sample(_ name: String) -> IdentityButton {
        IdentityButton(name: name, updated: updated, hits: $hits)
    }
}

private struct IdentityButton: View {
    let name: String
    let updated: Bool
    @Binding var hits: [String]
    @State private var token = UUID().uuidString

    var body: some View {
        VStack {
            Text(verbatim: "\(name):\(token)").font(.caption2)
            Button {
                hits.append(token)
                saveCallbacks(hits)
            } label: {
                Text("Same").id(updated)
            }
            .accessibilityIdentifier(name)
        }
    }
}
#endif
