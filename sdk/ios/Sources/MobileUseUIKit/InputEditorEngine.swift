#if DEBUG && (!os(iOS) || targetEnvironment(simulator))
import Foundation
#if !MOBILEUSE_SINGLE_MODULE
import MobileUseCore
import MobileUseProtocol
#endif

internal enum EditorKind: Equatable, Sendable {
    case textField
    case textView
    case custom
}

@MainActor
internal protocol TextInputEditor: AnyObject {
    var canBecomeFirstResponder: Bool { get }
    var isInActiveWindow: Bool { get }
    var editorKind: EditorKind { get }
    var hasMarkedText: Bool { get }
    var hasSelectedTextRange: Bool { get }
    var hasExplicitReturnKey: Bool { get }
    var supportsShouldChangeText: Bool { get }

    func selectedUtf16Range() -> NSRange?
    func documentEmptyState() -> Bool?
    func documentUtf16Length() -> Int?

    func unmarkText()
    func shouldAllowChange(in range: NSRange, replacement: String) -> Bool
    func insertText(_ text: String) -> Bool
    func replaceFullDocument(with text: String) -> Bool
    func shouldReturnTextField() -> Bool
    func performTextFieldReturn()
    func performCustomAction() -> Bool
}

@MainActor
internal enum InputEditorEngine {
    static func type(_ text: String, on candidate: (any TextInputEditor)?) throws -> InputEditResult {
        try Task.checkCancellation()
        let editor = try validate(candidate)
        guard editor.hasSelectedTextRange else {
            throw InputEditError(.unsupported, "Focused text input has no selection", delivery: .not_sent)
        }
        switch editor.editorKind {
        case .textField, .textView:
            guard editor.selectedUtf16Range() != nil else {
                throw InputEditError(.unsupported, "Focused text input has no valid selection range", delivery: .not_sent)
            }
        case .custom:
            break
        }
        try Task.checkCancellation()
        // Write boundary: side effects may already have been delivered if anything fails below.
        if editor.hasMarkedText {
            editor.unmarkText()
            guard editor.hasSelectedTextRange else {
                throw InputEditError(.unsupported, "Focused text input lost selection", delivery: .unknown)
            }
        }
        switch editor.editorKind {
        case .textField, .textView:
            guard let range = editor.selectedUtf16Range() else {
                throw InputEditError(.unsupported, "Focused text input lost selection", delivery: .unknown)
            }
            guard editor.shouldAllowChange(in: range, replacement: text) else {
                return InputEditResult()
            }
        case .custom:
            break
        }
        guard editor.insertText(text) else {
            throw InputEditError(.unsupported, "Focused text input lost selection", delivery: .unknown)
        }
        return InputEditResult()
    }

    static func fill(_ text: String, on candidate: (any TextInputEditor)?) throws -> InputEditResult {
        try Task.checkCancellation()
        let editor = try validate(candidate)
        guard let isEmpty = editor.documentEmptyState() else {
            throw InputEditError(.unsupported, "Focused text input has no document range", delivery: .not_sent)
        }
        if !editor.hasMarkedText && isEmpty && text.isEmpty {
            return InputEditResult()
        }
        switch editor.editorKind {
        case .textField, .textView:
            guard editor.documentUtf16Length() != nil else {
                throw InputEditError(.unsupported, "Focused text input has no valid document range", delivery: .not_sent)
            }
        case .custom:
            break
        }
        try Task.checkCancellation()
        // Write boundary: side effects may already have been delivered if anything fails below.
        if editor.hasMarkedText {
            editor.unmarkText()
            guard editor.documentEmptyState() != nil else {
                throw InputEditError(.unsupported, "Focused text input lost document range", delivery: .unknown)
            }
        }
        switch editor.editorKind {
        case .textField, .textView:
            guard let length = editor.documentUtf16Length() else {
                throw InputEditError(.unsupported, "Focused text input lost document range", delivery: .unknown)
            }
            let fullRange = NSRange(location: 0, length: length)
            guard editor.shouldAllowChange(in: fullRange, replacement: text) else {
                return InputEditResult()
            }
        case .custom:
            break
        }
        guard editor.replaceFullDocument(with: text) else {
            throw InputEditError(.unsupported, "Focused text input lost document range", delivery: .unknown)
        }
        return InputEditResult()
    }

    static func performEditorAction(on candidate: (any TextInputEditor)?) throws -> InputEditResult {
        try Task.checkCancellation()
        let editor = try validate(candidate)
        guard editor.hasExplicitReturnKey else {
            throw InputEditError(.unsupported, "Focused text input has no explicit editor action", delivery: .not_sent)
        }
        switch editor.editorKind {
        case .textView:
            throw InputEditError(.unsupported, "Multiline text view does not support editor action", delivery: .not_sent)
        case .textField:
            try Task.checkCancellation()
            // Write boundary: delegate or primaryActionTriggered may run below.
            if editor.shouldReturnTextField() {
                editor.performTextFieldReturn()
            }
            return InputEditResult()
        case .custom:
            guard editor.supportsShouldChangeText, editor.hasSelectedTextRange else {
                throw InputEditError(.unsupported, "Focused text input does not support editor action", delivery: .not_sent)
            }
            try Task.checkCancellation()
            // Write boundary: editor action dispatch may run below.
            guard editor.performCustomAction() else {
                throw InputEditError(.unsupported, "Focused text input lost selection", delivery: .unknown)
            }
            return InputEditResult()
        }
    }

    private static func validate(_ candidate: (any TextInputEditor)?) throws -> any TextInputEditor {
        guard let editor = candidate else {
            throw InputEditError(.notFound, "No focused text input", delivery: .not_sent)
        }
        guard editor.isInActiveWindow else {
            throw InputEditError(.notFound, "Focused text input is not in an active window", delivery: .not_sent)
        }
        guard editor.canBecomeFirstResponder else {
            throw InputEditError(.notFound, "Focused text input cannot become first responder", delivery: .not_sent)
        }
        return editor
    }
}
#endif
