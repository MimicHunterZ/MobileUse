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
internal protocol TextInputEditor {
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
        let editor = try validate(candidate)
        guard editor.hasSelectedTextRange else {
            throw InputEditError(.unsupported, "Focused text input has no selection", delivery: .not_sent)
        }
        return try replace(.selection, with: text, on: editor)
    }

    static func fill(_ text: String, on candidate: (any TextInputEditor)?) throws -> InputEditResult {
        let editor = try validate(candidate)
        guard let isEmpty = editor.documentEmptyState() else {
            throw InputEditError(.unsupported, "Focused text input has no document range", delivery: .not_sent)
        }
        if !editor.hasMarkedText && isEmpty && text.isEmpty {
            return InputEditResult()
        }
        return try replace(.document, with: text, on: editor)
    }

    private enum Scope { case selection, document }

    private static func replace(
        _ scope: Scope, with text: String, on editor: any TextInputEditor
    ) throws -> InputEditResult {
        func delegateRange() -> NSRange? {
            switch scope {
            case .selection: editor.selectedUtf16Range()
            case .document: editor.documentUtf16Length().map { NSRange(location: 0, length: $0) }
            }
        }

        if editor.editorKind != .custom, delegateRange() == nil {
            let name = scope == .selection ? "selection" : "document"
            throw InputEditError(.unsupported, "Focused text input has no valid \(name) range", delivery: .not_sent)
        }
        try Task.checkCancellation()
        // Unmarking may change the range and notify the app before the replacement itself.
        func lostRange() -> InputEditError {
            let name = scope == .selection ? "selection" : "document range"
            return InputEditError(.unsupported, "Focused text input lost \(name)", delivery: .unknown)
        }
        if editor.hasMarkedText {
            editor.unmarkText()
            let available = scope == .selection ? editor.hasSelectedTextRange : editor.documentEmptyState() != nil
            guard available else { throw lostRange() }
        }
        if editor.editorKind != .custom {
            guard let range = delegateRange() else { throw lostRange() }
            guard editor.shouldAllowChange(in: range, replacement: text) else { return InputEditResult() }
        }
        let applied = scope == .selection ? editor.insertText(text) : editor.replaceFullDocument(with: text)
        guard applied else { throw lostRange() }
        return InputEditResult()
    }

    static func performEditorAction(on candidate: (any TextInputEditor)?) throws -> InputEditResult {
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
        try Task.checkCancellation()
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
