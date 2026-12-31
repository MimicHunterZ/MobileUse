#if DEBUG && os(macOS)
import Foundation
import MobileUseCore
import MobileUseProtocol
@testable import MobileUseUIKit
import Testing

@MainActor
private final class FakeTextInputEditor: TextInputEditor {
    var canBecomeFirstResponder = true
    var isInActiveWindow = true
    var editorKind: EditorKind = .textField
    var hasMarkedText = false
    var hasSelectedTextRange = true
    var hasExplicitReturnKey = false
    var supportsShouldChangeText = false

    var selectionRange: NSRange? = NSRange(location: 0, length: 0)
    var documentEmpty: Bool? = false
    var documentLength: Int? = 0

    var allowChangeResult = true
    var insertResult = true
    var shouldReturnResult = true
    var replaceResult = true
    var customActionResult = true

    var onUnmark: (() -> Void)?
    var onShouldChange: (() -> Void)?
    var events: [String] = []

    func selectedUtf16Range() -> NSRange? {
        hasSelectedTextRange ? selectionRange : nil
    }

    func documentEmptyState() -> Bool? {
        documentEmpty
    }

    func documentUtf16Length() -> Int? {
        documentLength
    }

    func unmarkText() {
        events.append("unmark")
        hasMarkedText = false
        onUnmark?()
    }

    func shouldAllowChange(in range: NSRange, replacement: String) -> Bool {
        events.append("shouldChange(\(range.location),\(range.length),\(replacement))")
        onShouldChange?()
        return allowChangeResult
    }

    func insertText(_ text: String) -> Bool {
        events.append("insert(\(text))")
        return insertResult
    }

    func replaceFullDocument(with text: String) -> Bool {
        events.append("replace(\(text))")
        return replaceResult
    }

    func shouldReturnTextField() -> Bool {
        events.append("shouldReturn")
        return shouldReturnResult
    }

    func performTextFieldReturn() {
        events.append("textFieldReturn")
    }

    func performCustomAction() -> Bool {
        events.append("customAction")
        return customActionResult
    }
}

@Test
@MainActor
func inputEditorRejectsMissingInactiveOrStaleResponder() {
    #expect(throws: InputEditError(.notFound, "No focused text input", delivery: .not_sent)) {
        _ = try InputEditorEngine.type("a", on: nil)
    }

    let hidden = FakeTextInputEditor()
    hidden.isInActiveWindow = false
    #expect(throws: InputEditError(.notFound, "Focused text input is not in an active window", delivery: .not_sent)) {
        _ = try InputEditorEngine.fill("a", on: hidden)
    }
    #expect(hidden.events.isEmpty)

    let staleFlutter = FakeTextInputEditor()
    staleFlutter.editorKind = .custom
    staleFlutter.canBecomeFirstResponder = false
    #expect(throws: InputEditError(.notFound, "Focused text input cannot become first responder", delivery: .not_sent)) {
        _ = try InputEditorEngine.type("a", on: staleFlutter)
    }
    #expect(throws: InputEditError(.notFound, "Focused text input cannot become first responder", delivery: .not_sent)) {
        _ = try InputEditorEngine.fill("a", on: staleFlutter)
    }
    #expect(throws: InputEditError(.notFound, "Focused text input cannot become first responder", delivery: .not_sent)) {
        _ = try InputEditorEngine.performEditorAction(on: staleFlutter)
    }
    #expect(staleFlutter.events.isEmpty)
}

@Test
@MainActor
func inputEditorTypeHandlesMarkedTextDelegateRejectionAndCustomInputs() throws {
    // Missing selection -> UNSUPPORTED + not_sent
    let noSelection = FakeTextInputEditor()
    noSelection.hasSelectedTextRange = false
    #expect(throws: InputEditError(.unsupported, "Focused text input has no selection", delivery: .not_sent)) {
        _ = try InputEditorEngine.type("x", on: noSelection)
    }

    // UITextField with marked text -> unmark, recompute selection, delegate pre-check, insert once
    let tf = FakeTextInputEditor()
    tf.editorKind = .textField
    tf.hasMarkedText = true
    tf.selectionRange = NSRange(location: 0, length: 2)
    tf.onUnmark = {
        tf.selectionRange = NSRange(location: 2, length: 0)
    }
    #expect(try InputEditorEngine.type("应用", on: tf) == InputEditResult())
    #expect(tf.events == ["unmark", "shouldChange(2,0,应用)", "insert(应用)"])

    // Losing selection after unmarkText() -> UNSUPPORTED + unknown
    let lostSelection = FakeTextInputEditor()
    lostSelection.editorKind = .textField
    lostSelection.hasMarkedText = true
    lostSelection.onUnmark = {
        lostSelection.hasSelectedTextRange = false
    }
    #expect(throws: InputEditError(.unsupported, "Focused text input lost selection", delivery: .unknown)) {
        _ = try InputEditorEngine.type("x", on: lostSelection)
    }
    #expect(lostSelection.events == ["unmark"])

    // UITextView delegate reject stops before insertText and reports delivery=sent
    let tv = FakeTextInputEditor()
    tv.editorKind = .textView
    tv.selectionRange = NSRange(location: 1, length: 3)
    tv.allowChangeResult = false
    #expect(try InputEditorEngine.type("blocked", on: tv) == InputEditResult())
    #expect(tv.events == ["shouldChange(1,3,blocked)"])

    // Selection lost after shouldAllowChange (e.g. secure UITextField replace path) -> UNSUPPORTED + unknown
    let lostAfterDelegate = FakeTextInputEditor()
    lostAfterDelegate.editorKind = .textField
    lostAfterDelegate.selectionRange = NSRange(location: 3, length: 0)
    lostAfterDelegate.onShouldChange = {
        lostAfterDelegate.insertResult = false
    }
    #expect(throws: InputEditError(.unsupported, "Focused text input lost selection", delivery: .unknown)) {
        _ = try InputEditorEngine.type("123", on: lostAfterDelegate)
    }
    #expect(lostAfterDelegate.events == ["shouldChange(3,0,123)", "insert(123)"])

    // Custom UITextInput (FlutterTextInputView) skips shouldAllowChange and calls insertText directly
    let flutter = FakeTextInputEditor()
    flutter.editorKind = .custom
    flutter.supportsShouldChangeText = true
    flutter.hasMarkedText = true
    #expect(try InputEditorEngine.type("\n", on: flutter) == InputEditResult())
    #expect(flutter.events == ["unmark", "insert(\n)"])
}

@Test
@MainActor
func inputEditorFillHandlesEmptyShortCircuitMarkedTextAndDelegateRejection() throws {
    // Missing document range -> UNSUPPORTED + not_sent
    let noDoc = FakeTextInputEditor()
    noDoc.documentEmpty = nil
    #expect(throws: InputEditError(.unsupported, "Focused text input has no document range", delivery: .not_sent)) {
        _ = try InputEditorEngine.fill("abc", on: noDoc)
    }

    // Empty field + no marked text + fill("") -> short-circuit with zero callbacks
    let emptyField = FakeTextInputEditor()
    emptyField.documentEmpty = true
    emptyField.documentLength = 0
    #expect(try InputEditorEngine.fill("", on: emptyField) == InputEditResult())
    #expect(emptyField.events.isEmpty)

    // Marked text + empty document + fill("") -> must NOT short-circuit
    let markedEmpty = FakeTextInputEditor()
    markedEmpty.hasMarkedText = true
    markedEmpty.documentEmpty = true
    markedEmpty.documentLength = 0
    markedEmpty.onUnmark = {
        markedEmpty.documentEmpty = false
        markedEmpty.documentLength = 2
    }
    #expect(try InputEditorEngine.fill("", on: markedEmpty) == InputEditResult())
    #expect(markedEmpty.events == ["unmark", "shouldChange(0,2,)", "replace()"])

    // UIKit delegate rejecting clear stops before replaceFullDocument and returns sent
    let guarded = FakeTextInputEditor()
    guarded.editorKind = .textField
    guarded.documentEmpty = false
    guarded.documentLength = 5
    guarded.allowChangeResult = false
    #expect(try InputEditorEngine.fill("", on: guarded) == InputEditResult())
    #expect(guarded.events == ["shouldChange(0,5,)"])

    // Custom UITextInput (Flutter) skips UIKit delegate and calls replaceFullDocument once
    let flutter = FakeTextInputEditor()
    flutter.editorKind = .custom
    flutter.documentEmpty = false
    flutter.documentLength = 4
    #expect(try InputEditorEngine.fill("新Z🚀", on: flutter) == InputEditResult())
    #expect(flutter.events == ["replace(新Z🚀)"])

    // Document range lost after write boundary -> UNSUPPORTED + unknown
    let vanished = FakeTextInputEditor()
    vanished.editorKind = .custom
    vanished.documentEmpty = false
    vanished.replaceResult = false
    #expect(throws: InputEditError(.unsupported, "Focused text input lost document range", delivery: .unknown)) {
        _ = try InputEditorEngine.fill("abc", on: vanished)
    }
}

@Test
@MainActor
func inputEditorPerformActionBranchesForTextFieldTextViewAndCustomInputs() throws {
    // .default returnKeyType -> UNSUPPORTED + not_sent
    let defaultKey = FakeTextInputEditor()
    defaultKey.editorKind = .textField
    defaultKey.hasExplicitReturnKey = false
    #expect(throws: InputEditError(.unsupported, "Focused text input has no explicit editor action", delivery: .not_sent)) {
        _ = try InputEditorEngine.performEditorAction(on: defaultKey)
    }
    #expect(defaultKey.events.isEmpty)

    // UITextView with explicit returnKeyType -> still UNSUPPORTED + not_sent
    let textView = FakeTextInputEditor()
    textView.editorKind = .textView
    textView.hasExplicitReturnKey = true
    #expect(throws: InputEditError(.unsupported, "Multiline text view does not support editor action", delivery: .not_sent)) {
        _ = try InputEditorEngine.performEditorAction(on: textView)
    }
    #expect(textView.events.isEmpty)

    // UITextField delegate returning true -> shouldReturn + textFieldReturn (distinct from type insertText)
    let tfProceed = FakeTextInputEditor()
    tfProceed.editorKind = .textField
    tfProceed.hasExplicitReturnKey = true
    tfProceed.shouldReturnResult = true
    #expect(try InputEditorEngine.performEditorAction(on: tfProceed) == InputEditResult())
    #expect(tfProceed.events == ["shouldReturn", "textFieldReturn"])

    // UITextField delegate returning false -> shouldReturn only, no textFieldReturn
    let tfStop = FakeTextInputEditor()
    tfStop.editorKind = .textField
    tfStop.hasExplicitReturnKey = true
    tfStop.shouldReturnResult = false
    #expect(try InputEditorEngine.performEditorAction(on: tfStop) == InputEditResult())
    #expect(tfStop.events == ["shouldReturn"])

    // Custom UITextInput without shouldChangeText -> UNSUPPORTED + not_sent
    let customUnsupported = FakeTextInputEditor()
    customUnsupported.editorKind = .custom
    customUnsupported.hasExplicitReturnKey = true
    customUnsupported.supportsShouldChangeText = false
    customUnsupported.hasSelectedTextRange = true
    #expect(throws: InputEditError(.unsupported, "Focused text input does not support editor action", delivery: .not_sent)) {
        _ = try InputEditorEngine.performEditorAction(on: customUnsupported)
    }
    #expect(customUnsupported.events.isEmpty)

    // Custom UITextInput without selectedTextRange -> UNSUPPORTED + not_sent
    let customNoSelection = FakeTextInputEditor()
    customNoSelection.editorKind = .custom
    customNoSelection.hasExplicitReturnKey = true
    customNoSelection.supportsShouldChangeText = true
    customNoSelection.hasSelectedTextRange = false
    #expect(throws: InputEditError(.unsupported, "Focused text input does not support editor action", delivery: .not_sent)) {
        _ = try InputEditorEngine.performEditorAction(on: customNoSelection)
    }
    #expect(customNoSelection.events.isEmpty)

    // Custom UITextInput (Flutter) with both -> performCustomAction once, no insertText
    let customOk = FakeTextInputEditor()
    customOk.editorKind = .custom
    customOk.hasExplicitReturnKey = true
    customOk.supportsShouldChangeText = true
    customOk.hasSelectedTextRange = true
    #expect(try InputEditorEngine.performEditorAction(on: customOk) == InputEditResult())
    #expect(customOk.events == ["customAction"])
}

@Test
func inputEditorChecksCancellationBeforeTouchingEditor() async {
    let task = Task { @MainActor () -> [String] in
        withUnsafeCurrentTask { $0?.cancel() }
        let editor = FakeTextInputEditor()
        editor.hasExplicitReturnKey = true
        #expect(throws: CancellationError.self) {
            _ = try InputEditorEngine.type("a", on: editor)
        }
        #expect(throws: CancellationError.self) {
            _ = try InputEditorEngine.fill("a", on: editor)
        }
        #expect(throws: CancellationError.self) {
            _ = try InputEditorEngine.performEditorAction(on: editor)
        }
        return editor.events
    }
    let events = await task.value
    #expect(events.isEmpty)
}

@Test
@MainActor
func inputEditorRangeFailureDependsOnWhetherUnmarkAlreadyRan() {
    for marked in [false, true] {
        let field = FakeTextInputEditor()
        let view = FakeTextInputEditor()
        view.editorKind = .textView
        field.hasMarkedText = marked
        view.hasMarkedText = marked
        if marked {
            field.onUnmark = { [weak field] in field?.selectionRange = nil }
            view.onUnmark = { [weak view] in view?.documentLength = nil }
        } else {
            field.selectionRange = nil
            view.documentLength = nil
        }
        let delivery: InputEditFailure = marked ? .unknown : .not_sent
        let selection = marked ? "lost selection" : "has no valid selection range"
        let document = marked ? "lost document range" : "has no valid document range"
        #expect(throws: InputEditError(.unsupported, "Focused text input \(selection)", delivery: delivery)) {
            _ = try InputEditorEngine.type("x", on: field)
        }
        #expect(throws: InputEditError(.unsupported, "Focused text input \(document)", delivery: delivery)) {
            _ = try InputEditorEngine.fill("x", on: view)
        }
        #expect(field.events == (marked ? ["unmark"] : []))
        #expect(view.events == (marked ? ["unmark"] : []))
    }
}

@Test
@MainActor
func inputEditorRechecksCustomInputsAfterCompositionWithoutAskingForUIKitOffsets() throws {
    let custom = FakeTextInputEditor()
    custom.editorKind = .custom
    custom.selectionRange = nil
    custom.documentLength = nil
    #expect(try InputEditorEngine.type("a", on: custom) == InputEditResult())
    #expect(try InputEditorEngine.fill("b", on: custom) == InputEditResult())
    custom.hasMarkedText = true
    custom.onUnmark = { [weak custom] in custom?.documentEmpty = nil }
    #expect(throws: InputEditError(.unsupported, "Focused text input lost document range", delivery: .unknown)) {
        _ = try InputEditorEngine.fill("c", on: custom)
    }
    #expect(custom.events == ["insert(a)", "replace(b)", "unmark"])
}
#endif
