#if SWIFTUI || DEMO || LOCATE
import SwiftUI

struct SwiftUISample: View {
    var body: some View {
        VStack {
            Text(verbatim: "SwiftUI page")
                .accessibilityLabel("Page heading")
                .accessibilityIdentifier("heading")
            Button("Save") {}
                .accessibilityIdentifier("save")
                .disabled(true)
            Button("Save") {}
        }
    }
}
#endif
