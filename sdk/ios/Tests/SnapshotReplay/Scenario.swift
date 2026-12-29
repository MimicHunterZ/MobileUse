#if !MOBILEUSE_SINGLE_MODULE
import MobileUseCore
import MobileUseProtocol
#endif

// Drive the same SDK requests during acquisition and direct replay. The CLI
// independently finds the target in its own session. No node ID is recorded.
struct Scenario {
    let steps: [String]
    private var save: Int?

    init(_ name: String) throws {
        switch name {
        case "gestures": steps = ["tree"]
        case "swiftui": steps = ["tree", "yaml", "findSave", "findLabel", "findClass", "findID", "expand"]
        case "layout": steps = ["initial", "scrolled", "transformed"]
        default: throw CaptureError(.unsupported, "unknown scenario \(name)")
        }
    }

    func params(_ index: Int) throws -> UiGetTreeParams {
        guard steps.indices.contains(index) else {
            throw CaptureError(.invalidArgs, "extra ui.getTree at frame \(index)")
        }
        guard steps[index] == "expand" else { return .init(includeHidden: true) }
        guard let save else { throw CaptureError(.invalidArgs, "missing save target for subtree") }
        return .init(includeHidden: true, targetIds: [save])
    }

    mutating func observe(_ tree: UiGetTreeResult, at index: Int) throws {
        guard steps[index] == "findID" else { return }
        var stack = tree.roots
        while let node = stack.popLast() {
            if node.testId == "save" {
                guard save == nil else { throw CaptureError(.ambiguous, "duplicate save target") }
                save = node.id
            }
            stack += node.children ?? []
        }
    }
}
