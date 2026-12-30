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
        try Task.checkCancellation()
        return try InputEditorEngine.type(text, on: try Self.focusedEditor())
    }

    @MainActor
    public func fill(_ text: String) throws -> InputEditResult {
        try Task.checkCancellation()
        return try InputEditorEngine.fill(text, on: try Self.focusedEditor())
    }

    @MainActor
    public func performEditorAction() throws -> InputEditResult {
        try Task.checkCancellation()
        return try InputEditorEngine.performEditorAction(on: try Self.focusedEditor())
    }

    @MainActor
    private static func focusedEditor() throws -> UIKitTextInputEditor? {
        let windows: [UIWindow]
        do {
            windows = try MobileUseUIKit.activeWindows()
        } catch let error as CaptureError {
            throw InputEditError(error.code, error.message, delivery: .not_sent)
        }
        guard let responder = FirstResponderCapture.locate(),
              let textInput = responder as? any UITextInput,
              let view = responder as? UIView else {
            return nil
        }
        let isInActiveWindow = !view.isHidden && (view.window.map { window in
            windows.contains { $0 === window }
        } ?? false)
        return UIKitTextInputEditor(
            responder: responder,
            textInput: textInput,
            isInActiveWindow: isInActiveWindow
        )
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
private final class UIKitTextInputEditor: TextInputEditor {
    private enum Target {
        case textField(UITextField)
        case textView(UITextView)
        case custom(UIResponder, any UITextInput)

        var responder: UIResponder {
            switch self {
            case .textField(let textField): textField
            case .textView(let textView): textView
            case .custom(let responder, _): responder
            }
        }

        var textInput: any UITextInput {
            switch self {
            case .textField(let textField): textField
            case .textView(let textView): textView
            case .custom(_, let textInput): textInput
            }
        }
    }

    private let target: Target
    let isInActiveWindow: Bool

    init(responder: UIResponder, textInput: any UITextInput, isInActiveWindow: Bool) {
        if let textField = responder as? UITextField {
            self.target = .textField(textField)
        } else if let textView = responder as? UITextView {
            self.target = .textView(textView)
        } else {
            self.target = .custom(responder, textInput)
        }
        self.isInActiveWindow = isInActiveWindow
    }

    var canBecomeFirstResponder: Bool {
        target.responder.canBecomeFirstResponder
    }

    var editorKind: EditorKind {
        switch target {
        case .textField: .textField
        case .textView: .textView
        case .custom: .custom
        }
    }

    var hasMarkedText: Bool {
        target.textInput.markedTextRange != nil
    }

    var hasSelectedTextRange: Bool {
        target.textInput.selectedTextRange != nil
    }

    var hasExplicitReturnKey: Bool {
        switch target {
        case .textField(let textField):
            textField.returnKeyType != .default
        case .textView(let textView):
            textView.returnKeyType != .default
        case .custom(_, let textInput):
            (textInput.returnKeyType ?? .default) != .default
        }
    }

    var supportsShouldChangeText: Bool {
        target.responder.responds(to: #selector(UITextInput.shouldChangeText(in:replacementText:)))
    }

    func selectedUtf16Range() -> NSRange? {
        let textInput = target.textInput
        guard let range = textInput.selectedTextRange else { return nil }
        let location = textInput.offset(from: textInput.beginningOfDocument, to: range.start)
        let length = textInput.offset(from: range.start, to: range.end)
        guard location >= 0, length >= 0 else { return nil }
        return NSRange(location: location, length: length)
    }

    func documentEmptyState() -> Bool? {
        let textInput = target.textInput
        return textInput.textRange(from: textInput.beginningOfDocument, to: textInput.endOfDocument)?.isEmpty
    }

    func documentUtf16Length() -> Int? {
        let textInput = target.textInput
        guard textInput.textRange(from: textInput.beginningOfDocument, to: textInput.endOfDocument) != nil else {
            return nil
        }
        let length = textInput.offset(from: textInput.beginningOfDocument, to: textInput.endOfDocument)
        guard length >= 0 else { return nil }
        return length
    }

    func unmarkText() {
        target.textInput.unmarkText()
    }

    func shouldAllowChange(in range: NSRange, replacement: String) -> Bool {
        switch target {
        case .textField(let textField):
            textField.delegate?.textField?(
                textField,
                shouldChangeCharactersIn: range,
                replacementString: replacement
            ) ?? true
        case .textView(let textView):
            textView.delegate?.textView?(
                textView,
                shouldChangeTextIn: range,
                replacementText: replacement
            ) ?? true
        case .custom:
            true
        }
    }

    func insertText(_ text: String) -> Bool {
        // Secure UITextField (including SwiftUI SecureField) keeps an internal
        // clear-on-insertText flag armed after programmatic replacement or re-focus
        // even when clearsOnInsertion is false. Replacing selectedTextRange directly
        // mutates only the range already checked with the delegate.
        switch target {
        case .textField(let textField) where textField.isSecureTextEntry:
            guard let selectedRange = textField.selectedTextRange else {
                return false
            }
            textField.replace(selectedRange, withText: text)
            return true
        case .textField, .textView, .custom:
            target.textInput.insertText(text)
            return true
        }
    }

    func replaceFullDocument(with text: String) -> Bool {
        let textInput = target.textInput
        guard let all = textInput.textRange(from: textInput.beginningOfDocument, to: textInput.endOfDocument) else {
            return false
        }
        textInput.replace(all, withText: text)
        return true
    }

    func shouldReturnTextField() -> Bool {
        switch target {
        case .textField(let textField):
            textField.delegate?.textFieldShouldReturn?(textField) ?? true
        case .textView, .custom:
            false
        }
    }

    func performTextFieldReturn() {
        target.textInput.insertText("\n")
    }

    func performCustomAction() -> Bool {
        let textInput = target.textInput
        guard let selectedRange = textInput.selectedTextRange else {
            return false
        }
        _ = textInput.shouldChangeText?(in: selectedRange, replacementText: "\n")
        return true
    }
}
#endif
