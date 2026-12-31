#if DEBUG && os(iOS) && targetEnvironment(simulator)
#if !MOBILEUSE_SINGLE_MODULE
import MobileUseCore
import MobileUseProtocol
#endif
import UIKit

public struct UIKitInputService: InputService {
    public init() {}

    @MainActor
    public func type(_ text: String) throws -> InputEditResult {
        try InputEditorEngine.type(text, on: try Self.focusedEditor())
    }

    @MainActor
    public func fill(_ text: String) throws -> InputEditResult {
        try InputEditorEngine.fill(text, on: try Self.focusedEditor())
    }

    @MainActor
    public func performEditorAction() throws -> InputEditResult {
        try InputEditorEngine.performEditorAction(on: try Self.focusedEditor())
    }

    @MainActor
    private static func focusedEditor() throws -> UIKitTextInputEditor? {
        try Task.checkCancellation()
        let windows: [UIWindow]
        do {
            windows = try MobileUseUIKit.activeWindows()
        } catch let error as CaptureError {
            throw InputEditError(error.code, error.message, delivery: .not_sent)
        }
        guard let input = FirstResponderCapture.locate() as? UIView & UITextInput else { return nil }
        let active = !input.isHidden && (input.window.map { window in
            windows.contains { $0 === window }
        } ?? false)
        return UIKitTextInputEditor(input: input, isInActiveWindow: active)
    }
}

@MainActor
private enum FirstResponderCapture {
    static weak var current: UIResponder?

    static func locate() -> UIResponder? {
        current = nil
        _ = UIApplication.shared.sendAction(
            #selector(UIResponder.mobileUseCaptureFirstResponder),
            to: nil,
            from: nil,
            for: nil
        )
        let responder = current
        current = nil
        return responder
    }
}

private extension UIResponder {
    @objc func mobileUseCaptureFirstResponder() {
        FirstResponderCapture.current = self
    }
}

@MainActor
private struct UIKitTextInputEditor: TextInputEditor {
    let input: UIView & UITextInput
    let isInActiveWindow: Bool

    var canBecomeFirstResponder: Bool {
        input.canBecomeFirstResponder
    }

    var editorKind: EditorKind {
        switch input {
        case is UITextField: .textField
        case is UITextView: .textView
        default: .custom
        }
    }

    var hasMarkedText: Bool {
        input.markedTextRange != nil
    }

    var hasSelectedTextRange: Bool {
        input.selectedTextRange != nil
    }

    var hasExplicitReturnKey: Bool {
        (input.returnKeyType ?? .default) != .default
    }

    var supportsShouldChangeText: Bool {
        input.responds(to: #selector(UITextInput.shouldChangeText(in:replacementText:)))
    }

    func selectedUtf16Range() -> NSRange? {
        guard let range = input.selectedTextRange else { return nil }
        let location = input.offset(from: input.beginningOfDocument, to: range.start)
        let length = input.offset(from: range.start, to: range.end)
        guard location >= 0, length >= 0 else { return nil }
        return NSRange(location: location, length: length)
    }

    private var documentRange: UITextRange? {
        input.textRange(from: input.beginningOfDocument, to: input.endOfDocument)
    }

    func documentEmptyState() -> Bool? {
        documentRange?.isEmpty
    }

    func documentUtf16Length() -> Int? {
        guard documentRange != nil else { return nil }
        let length = input.offset(from: input.beginningOfDocument, to: input.endOfDocument)
        guard length >= 0 else { return nil }
        return length
    }

    func unmarkText() {
        input.unmarkText()
    }

    func shouldAllowChange(in range: NSRange, replacement: String) -> Bool {
        switch input {
        case let textField as UITextField:
            textField.delegate?.textField?(
                textField,
                shouldChangeCharactersIn: range,
                replacementString: replacement
            ) ?? true
        case let textView as UITextView:
            textView.delegate?.textView?(
                textView,
                shouldChangeTextIn: range,
                replacementText: replacement
            ) ?? true
        default:
            true
        }
    }

    func insertText(_ text: String) -> Bool {
        // Secure UITextField (including SwiftUI SecureField) keeps an internal
        // clear-on-insertText flag armed after programmatic replacement or re-focus
        // even when clearsOnInsertion is false. Replacing selectedTextRange directly
        // mutates only the range already checked with the delegate.
        if let field = input as? UITextField, field.isSecureTextEntry {
            guard let selectedRange = field.selectedTextRange else { return false }
            field.replace(selectedRange, withText: text)
        } else {
            input.insertText(text)
        }
        return true
    }

    func replaceFullDocument(with text: String) -> Bool {
        guard let all = documentRange else { return false }
        input.replace(all, withText: text)
        return true
    }

    func shouldReturnTextField() -> Bool {
        guard let field = input as? UITextField else { return false }
        return field.delegate?.textFieldShouldReturn?(field) ?? true
    }

    func performTextFieldReturn() {
        input.insertText("\n")
    }

    func performCustomAction() -> Bool {
        guard let selectedRange = input.selectedTextRange else {
            return false
        }
        _ = input.shouldChangeText?(in: selectedRange, replacementText: "\n")
        return true
    }
}
#endif
