#if DEMO
import SwiftUI
import UIKit

@MainActor
func makeEditorDemoController() -> UIViewController {
    EditorDemoViewController()
}

private func escapeVisible(_ text: String) -> String {
    text
        .replacingOccurrences(of: "\\", with: "\\\\")
        .replacingOccurrences(of: "\n", with: "\\n")
        .replacingOccurrences(of: "\r", with: "\\r")
}

@MainActor
private final class EditorDemoViewController: UIViewController {
    private enum Section {
        case uikit
        case swiftui
    }

    private let uikitTabButton = UIButton(type: .system)
    private let swiftuiTabButton = UIButton(type: .system)
    private let containerView = UIView()

    private lazy var uikitController = EditorUIKitViewController()
    private lazy var swiftuiController = UIHostingController(rootView: EditorSwiftUIView())
    private var activeSection: Section?
    private var activeChild: UIViewController?

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground

        configureTabButton(uikitTabButton, title: "UIKit", id: "editor-tab-uikit") { [weak self] in
            self?.select(.uikit)
        }
        configureTabButton(swiftuiTabButton, title: "SwiftUI", id: "editor-tab-swiftui") { [weak self] in
            self?.select(.swiftui)
        }

        let tabStack = UIStackView(arrangedSubviews: [uikitTabButton, swiftuiTabButton])
        tabStack.axis = .horizontal
        tabStack.distribution = .fillEqually
        tabStack.spacing = 8
        tabStack.translatesAutoresizingMaskIntoConstraints = false

        containerView.translatesAutoresizingMaskIntoConstraints = false

        view.addSubview(tabStack)
        view.addSubview(containerView)

        NSLayoutConstraint.activate([
            tabStack.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 6),
            tabStack.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 12),
            tabStack.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -12),
            tabStack.heightAnchor.constraint(equalToConstant: 34),

            containerView.topAnchor.constraint(equalTo: tabStack.bottomAnchor, constant: 6),
            containerView.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor),
            containerView.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
            containerView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])

        select(.uikit)
    }

    private func configureTabButton(
        _ button: UIButton,
        title: String,
        id: String,
        action: @escaping @MainActor () -> Void
    ) {
        button.setTitle(title, for: .normal)
        button.accessibilityIdentifier = id
        button.titleLabel?.font = .systemFont(ofSize: 14, weight: .semibold)
        button.layer.cornerRadius = 8
        button.addAction(UIAction { _ in action() }, for: .touchUpInside)
    }

    private func select(_ section: Section) {
        guard activeSection != section else { return }
        view.endEditing(true)

        if let current = activeChild {
            current.willMove(toParent: nil)
            current.view.removeFromSuperview()
            current.removeFromParent()
        }

        let next: UIViewController = switch section {
        case .uikit: uikitController
        case .swiftui: swiftuiController
        }

        addChild(next)
        next.view.translatesAutoresizingMaskIntoConstraints = false
        containerView.addSubview(next.view)
        NSLayoutConstraint.activate([
            next.view.topAnchor.constraint(equalTo: containerView.topAnchor),
            next.view.leadingAnchor.constraint(equalTo: containerView.leadingAnchor),
            next.view.trailingAnchor.constraint(equalTo: containerView.trailingAnchor),
            next.view.bottomAnchor.constraint(equalTo: containerView.bottomAnchor),
        ])
        next.didMove(toParent: self)

        activeSection = section
        activeChild = next
        updateTabAppearance()
    }

    private func updateTabAppearance() {
        let isUIKit = activeSection == .uikit
        uikitTabButton.backgroundColor = isUIKit ? .systemBlue : .secondarySystemFill
        uikitTabButton.setTitleColor(isUIKit ? .white : .label, for: .normal)
        swiftuiTabButton.backgroundColor = isUIKit ? .secondarySystemFill : .systemBlue
        swiftuiTabButton.setTitleColor(isUIKit ? .label : .white, for: .normal)
    }
}

@MainActor
private final class EditorUIKitViewController: UIViewController, UITextFieldDelegate, UITextViewDelegate {
    private let scrollView = UIScrollView()
    private let stackView = UIStackView()

    private let statusTextLabel = UILabel()
    private let statusCountsLabel = UILabel()
    private let statusMetaLabel = UILabel()

    private let searchField = UITextField()
    private let filteredField = UITextField()
    private let primaryField = UITextField()
    private let defaultField = UITextField()
    private let multilineView = UITextView()
    private let rejectClearButton = UIButton(type: .system)

    private var activeFieldName = "none"
    private var changeCount = 0
    private var tvChangeCount = 0
    private var shouldChangeCount = 0
    private var tvShouldChangeCount = 0
    private var submitCount = 0
    private var delegateReturnCount = 0
    private var primaryActionCount = 0
    private var lastSubmitted = ""
    private var rejectClear = false

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground

        scrollView.translatesAutoresizingMaskIntoConstraints = false
        scrollView.alwaysBounceVertical = true
        scrollView.keyboardDismissMode = .none
        scrollView.contentInset = UIEdgeInsets(top: 0, left: 0, bottom: 320, right: 0)
        view.addSubview(scrollView)

        stackView.axis = .vertical
        stackView.spacing = 8
        stackView.alignment = .fill
        stackView.isLayoutMarginsRelativeArrangement = true
        stackView.layoutMargins = UIEdgeInsets(top: 4, left: 12, bottom: 16, right: 12)
        stackView.translatesAutoresizingMaskIntoConstraints = false
        scrollView.addSubview(stackView)

        NSLayoutConstraint.activate([
            scrollView.topAnchor.constraint(equalTo: view.topAnchor),
            scrollView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            scrollView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            scrollView.bottomAnchor.constraint(equalTo: view.bottomAnchor),

            stackView.topAnchor.constraint(equalTo: scrollView.contentLayoutGuide.topAnchor),
            stackView.leadingAnchor.constraint(equalTo: scrollView.contentLayoutGuide.leadingAnchor),
            stackView.trailingAnchor.constraint(equalTo: scrollView.contentLayoutGuide.trailingAnchor),
            stackView.bottomAnchor.constraint(equalTo: scrollView.contentLayoutGuide.bottomAnchor),
            stackView.widthAnchor.constraint(equalTo: scrollView.frameLayoutGuide.widthAnchor),
        ])

        setupStatusLabels()
        setupHelperButtons()
        setupFields()
        updateStatus()
    }

    private func setupStatusLabels() {
        for (label, id) in [
            (statusTextLabel, "uikit-status-text"),
            (statusCountsLabel, "uikit-status-counts"),
            (statusMetaLabel, "uikit-status-meta"),
        ] {
            label.accessibilityIdentifier = id
            label.font = .monospacedSystemFont(ofSize: 11, weight: .regular)
            label.textColor = .label
            label.numberOfLines = 2
            stackView.addArrangedSubview(label)
        }
    }

    private func setupHelperButtons() {
        let row1 = UIStackView(arrangedSubviews: [
            makeHelperButton(title: "Blur", id: "uikit-btn-blur") { [weak self] in
                self?.blurActive()
            },
            makeHelperButton(title: "Cursor A|B", id: "uikit-btn-cursor-ab") { [weak self] in
                self?.setCursorAB()
            },
            makeHelperButton(title: "Select Mid", id: "uikit-btn-select-mid") { [weak self] in
                self?.selectMiddle()
            },
            makeHelperButton(title: "Set Marked", id: "uikit-btn-set-marked") { [weak self] in
                self?.setMarkedSample()
            },
        ])
        row1.axis = .horizontal
        row1.distribution = .fillEqually
        row1.spacing = 6

        configureHelperButton(rejectClearButton, title: "RejectClear: off", id: "uikit-btn-reject-clear") { [weak self] in
            self?.toggleRejectClear()
        }
        let row2 = UIStackView(arrangedSubviews: [
            rejectClearButton,
            makeHelperButton(title: "Show Alert", id: "uikit-btn-show-alert") { [weak self] in
                self?.showAlert()
            },
            makeHelperButton(title: "Reset", id: "uikit-btn-reset") { [weak self] in
                self?.resetAll()
            },
        ])
        row2.axis = .horizontal
        row2.distribution = .fillEqually
        row2.spacing = 6

        stackView.addArrangedSubview(row1)
        stackView.addArrangedSubview(row2)
    }

    private func makeHelperButton(
        title: String,
        id: String,
        action: @escaping @MainActor () -> Void
    ) -> UIButton {
        let button = UIButton(type: .system)
        configureHelperButton(button, title: title, id: id, action: action)
        return button
    }

    private func configureHelperButton(
        _ button: UIButton,
        title: String,
        id: String,
        action: @escaping @MainActor () -> Void
    ) {
        button.setTitle(title, for: .normal)
        button.accessibilityIdentifier = id
        button.titleLabel?.font = .systemFont(ofSize: 12, weight: .medium)
        button.titleLabel?.adjustsFontSizeToFitWidth = true
        button.titleLabel?.minimumScaleFactor = 0.75
        button.backgroundColor = .secondarySystemFill
        button.layer.cornerRadius = 6
        button.heightAnchor.constraint(equalToConstant: 32).isActive = true
        button.addAction(UIAction { _ in action() }, for: .touchUpInside)
    }

    private func setupFields() {
        configureTextField(
            searchField,
            placeholder: "UIKit Search (.search)",
            id: "uikit-search",
            returnKeyType: .search,
            name: "search"
        )
        configureTextField(
            filteredField,
            placeholder: "UIKit Filtered (max 8, deny 删)",
            id: "uikit-filtered",
            returnKeyType: .next,
            name: "filtered"
        )
        configureTextField(
            primaryField,
            placeholder: "UIKit Done (primaryAction)",
            id: "uikit-primary",
            returnKeyType: .done,
            name: "primary"
        )
        primaryField.addAction(
            UIAction { [weak self] _ in
                guard let self else { return }
                self.primaryActionCount += 1
                self.submitCount += 1
                self.lastSubmitted = "primary:\(self.primaryField.text ?? "")"
                self.updateStatus()
            },
            for: .primaryActionTriggered
        )
        configureTextField(
            defaultField,
            placeholder: "UIKit Default (.default)",
            id: "uikit-default",
            returnKeyType: .default,
            name: "default"
        )

        multilineView.accessibilityIdentifier = "uikit-multiline"
        multilineView.accessibilityLabel = "UIKit Multiline"
        multilineView.returnKeyType = .send
        multilineView.delegate = self
        multilineView.font = .systemFont(ofSize: 15)
        multilineView.autocorrectionType = .no
        multilineView.autocapitalizationType = .none
        multilineView.spellCheckingType = .no
        multilineView.smartQuotesType = .no
        multilineView.smartDashesType = .no
        multilineView.smartInsertDeleteType = .no
        multilineView.layer.borderWidth = 1
        multilineView.layer.borderColor = UIColor.separator.cgColor
        multilineView.layer.cornerRadius = 6
        multilineView.heightAnchor.constraint(equalToConstant: 64).isActive = true

        for field in [searchField, filteredField, primaryField, defaultField] {
            stackView.addArrangedSubview(field)
        }
        stackView.addArrangedSubview(multilineView)
    }

    private func configureTextField(
        _ field: UITextField,
        placeholder: String,
        id: String,
        returnKeyType: UIReturnKeyType,
        name: String
    ) {
        field.placeholder = placeholder
        field.accessibilityIdentifier = id
        field.borderStyle = .roundedRect
        field.returnKeyType = returnKeyType
        field.delegate = self
        field.autocorrectionType = .no
        field.autocapitalizationType = .none
        field.spellCheckingType = .no
        field.smartQuotesType = .no
        field.smartDashesType = .no
        field.smartInsertDeleteType = .no
        field.heightAnchor.constraint(equalToConstant: 36).isActive = true
        field.addAction(
            UIAction { [weak self] _ in
                self?.activeFieldName = name
                self?.updateStatus()
            },
            for: .editingDidBegin
        )
        field.addAction(
            UIAction { [weak self] _ in
                self?.activeFieldName = name
                self?.changeCount += 1
                self?.updateStatus()
            },
            for: .editingChanged
        )
    }

    private func activeInputAndName() -> (UIResponder & UITextInput, String) {
        let fields: [(UITextField, String)] = [
            (searchField, "search"),
            (filteredField, "filtered"),
            (primaryField, "primary"),
            (defaultField, "default"),
        ]
        for (field, name) in fields where field.isFirstResponder {
            return (field, name)
        }
        if multilineView.isFirstResponder {
            return (multilineView, "multiline")
        }
        searchField.becomeFirstResponder()
        return (searchField, "search")
    }

    private func setText(_ value: String, on input: UIResponder & UITextInput) {
        if let field = input as? UITextField {
            field.text = value
        } else if let textView = input as? UITextView {
            textView.text = value
        }
    }

    private func blurActive() {
        view.endEditing(true)
        activeFieldName = "none"
        updateStatus()
    }

    private func setCursorAB() {
        let (input, name) = activeInputAndName()
        activeFieldName = name
        setText("AB", on: input)
        if let pos = input.position(from: input.beginningOfDocument, offset: 1) {
            input.selectedTextRange = input.textRange(from: pos, to: pos)
        }
        updateStatus()
    }

    private func selectMiddle() {
        let (input, name) = activeInputAndName()
        activeFieldName = name
        setText("A中A🙂B", on: input)
        if let start = input.position(from: input.beginningOfDocument, offset: 1),
           let end = input.position(from: input.beginningOfDocument, offset: 5) {
            input.selectedTextRange = input.textRange(from: start, to: end)
        }
        updateStatus()
    }

    private func setMarkedSample() {
        let (input, name) = activeInputAndName()
        activeFieldName = name
        input.setMarkedText("拼", selectedRange: NSRange(location: 1, length: 0))
        updateStatus()
    }

    private func toggleRejectClear() {
        rejectClear.toggle()
        rejectClearButton.setTitle("RejectClear: \(rejectClear ? "on" : "off")", for: .normal)
        updateStatus()
    }

    private func showAlert() {
        let alert = UIAlertController(title: "Editor Alert", message: "Overlay alert", preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default))
        present(alert, animated: true)
    }

    private func resetAll() {
        searchField.text = ""
        filteredField.text = ""
        primaryField.text = ""
        defaultField.text = ""
        multilineView.text = ""
        changeCount = 0
        tvChangeCount = 0
        shouldChangeCount = 0
        tvShouldChangeCount = 0
        submitCount = 0
        delegateReturnCount = 0
        primaryActionCount = 0
        lastSubmitted = ""
        rejectClear = false
        rejectClearButton.setTitle("RejectClear: off", for: .normal)
        updateStatus()
    }

    private func currentDisplayText() -> (text: String, marked: Bool) {
        switch activeFieldName {
        case "search":
            return (searchField.text ?? "", searchField.markedTextRange != nil)
        case "filtered":
            return (filteredField.text ?? "", filteredField.markedTextRange != nil)
        case "primary":
            return (primaryField.text ?? "", primaryField.markedTextRange != nil)
        case "default":
            return (defaultField.text ?? "", defaultField.markedTextRange != nil)
        case "multiline":
            return (multilineView.text ?? "", multilineView.markedTextRange != nil)
        default:
            return (searchField.text ?? "", searchField.markedTextRange != nil)
        }
    }

    private func updateStatus() {
        let state = currentDisplayText()
        statusTextLabel.text = "active=\(activeFieldName) text=\"\(escapeVisible(state.text))\""
        statusCountsLabel.text =
            "chg=\(changeCount) tvChg=\(tvChangeCount) sc=\(shouldChangeCount) tvSc=\(tvShouldChangeCount) sub=\(submitCount) delRet=\(delegateReturnCount) pri=\(primaryActionCount)"
        statusMetaLabel.text =
            "last=\"\(escapeVisible(lastSubmitted))\" rejectClear=\(rejectClear ? "on" : "off") marked=\(state.marked ? "yes" : "no")"
    }

    // MARK: - UITextFieldDelegate

    func textField(
        _ textField: UITextField,
        shouldChangeCharactersIn range: NSRange,
        replacementString string: String
    ) -> Bool {
        shouldChangeCount += 1
        defer { updateStatus() }
        guard textField === filteredField else { return true }
        let current = textField.text ?? ""
        let nsCurrent = current as NSString
        guard range.location != NSNotFound, range.location + range.length <= nsCurrent.length else {
            return false
        }
        let next = nsCurrent.replacingCharacters(in: range, with: string)
        if string.contains("删") { return false }
        if rejectClear && !current.isEmpty && next.isEmpty { return false }
        if next.count > 8 { return false }
        return true
    }

    func textFieldShouldReturn(_ textField: UITextField) -> Bool {
        delegateReturnCount += 1
        if textField === searchField {
            submitCount += 1
            lastSubmitted = "search:\(textField.text ?? "")"
        } else if textField === filteredField {
            submitCount += 1
            lastSubmitted = "filtered:\(textField.text ?? "")"
        } else if textField === defaultField {
            submitCount += 1
            lastSubmitted = "default:\(textField.text ?? "")"
        }
        // primaryField records submitCount inside its .primaryActionTriggered handler.
        updateStatus()
        return true
    }

    // MARK: - UITextViewDelegate

    func textViewDidBeginEditing(_ textView: UITextView) {
        activeFieldName = "multiline"
        updateStatus()
    }

    func textView(
        _ textView: UITextView,
        shouldChangeTextIn range: NSRange,
        replacementText text: String
    ) -> Bool {
        tvShouldChangeCount += 1
        defer { updateStatus() }
        let current = textView.text ?? ""
        let nsCurrent = current as NSString
        guard range.location != NSNotFound, range.location + range.length <= nsCurrent.length else {
            return false
        }
        let next = nsCurrent.replacingCharacters(in: range, with: text)
        if text.contains("删") { return false }
        if rejectClear && !current.isEmpty && next.isEmpty { return false }
        return true
    }

    func textViewDidChange(_ textView: UITextView) {
        activeFieldName = "multiline"
        tvChangeCount += 1
        changeCount += 1
        updateStatus()
    }
}

private struct EditorSwiftUIView: View {
    private enum Field: String, Hashable {
        case search
        case defaultField = "default"
        case secure
        case editor
    }

    @FocusState private var focusedField: Field?
    @State private var searchText = ""
    @State private var defaultText = ""
    @State private var secureText = ""
    @State private var editorText = ""

    @State private var changeCount = 0
    @State private var searchChangeCount = 0
    @State private var secureChangeCount = 0
    @State private var editorChangeCount = 0
    @State private var submitCount = 0
    @State private var lastSubmitted = ""

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                Text(verbatim: "focus=\(focusedField?.rawValue ?? "none")")
                    .font(.system(size: 11, design: .monospaced))
                    .accessibilityIdentifier("swiftui-status-focus")

                Text(
                    verbatim:
                        "search=\"\(escapeVisible(searchText))\" def=\"\(escapeVisible(defaultText))\" secLen=\(secureText.count) ed=\"\(escapeVisible(editorText))\""
                )
                .font(.system(size: 11, design: .monospaced))
                .accessibilityIdentifier("swiftui-status-text")

                Text(
                    verbatim:
                        "chg=\(changeCount) sChg=\(searchChangeCount) secChg=\(secureChangeCount) edChg=\(editorChangeCount) sub=\(submitCount) last=\"\(escapeVisible(lastSubmitted))\""
                )
                .font(.system(size: 11, design: .monospaced))
                .accessibilityIdentifier("swiftui-status-counts")

                HStack(spacing: 8) {
                    Button("Blur") {
                        focusedField = nil
                    }
                    .frame(maxWidth: .infinity, minHeight: 32)
                    .background(Color(uiColor: .secondarySystemFill))
                    .cornerRadius(6)
                    .accessibilityIdentifier("swiftui-btn-blur")

                    Button("Reset Counts") {
                        changeCount = 0
                        searchChangeCount = 0
                        secureChangeCount = 0
                        editorChangeCount = 0
                        submitCount = 0
                        lastSubmitted = ""
                    }
                    .frame(maxWidth: .infinity, minHeight: 32)
                    .background(Color(uiColor: .secondarySystemFill))
                    .cornerRadius(6)
                    .accessibilityIdentifier("swiftui-btn-reset")
                }

                TextField("SwiftUI Search (.search)", text: $searchText)
                    .textFieldStyle(.roundedBorder)
                    .autocorrectionDisabled(true)
                    .textInputAutocapitalization(.never)
                    .focused($focusedField, equals: .search)
                    .submitLabel(.search)
                    .onSubmit {
                        submitCount += 1
                        lastSubmitted = "search:\(searchText)"
                    }
                    .onChange(of: searchText) { _ in
                        searchChangeCount += 1
                        changeCount += 1
                    }
                    .accessibilityIdentifier("swiftui-search")

                TextField("SwiftUI Default (no submitLabel)", text: $defaultText)
                    .textFieldStyle(.roundedBorder)
                    .autocorrectionDisabled(true)
                    .textInputAutocapitalization(.never)
                    .focused($focusedField, equals: .defaultField)
                    .onChange(of: defaultText) { _ in
                        changeCount += 1
                    }
                    .accessibilityIdentifier("swiftui-default")

                SecureField("SwiftUI Secure (.done)", text: $secureText)
                    .textFieldStyle(.roundedBorder)
                    .autocorrectionDisabled(true)
                    .textInputAutocapitalization(.never)
                    .focused($focusedField, equals: .secure)
                    .submitLabel(.done)
                    .onSubmit {
                        submitCount += 1
                        lastSubmitted = "secure:\(secureText)"
                    }
                    .onChange(of: secureText) { _ in
                        secureChangeCount += 1
                        changeCount += 1
                    }
                    .accessibilityIdentifier("swiftui-secure")

                TextEditor(text: $editorText)
                    .frame(height: 68)
                    .overlay(
                        RoundedRectangle(cornerRadius: 6)
                            .stroke(Color.secondary.opacity(0.4), lineWidth: 1)
                    )
                    .autocorrectionDisabled(true)
                    .textInputAutocapitalization(.never)
                    .focused($focusedField, equals: .editor)
                    .onChange(of: editorText) { _ in
                        editorChangeCount += 1
                        changeCount += 1
                    }
                    .accessibilityLabel("SwiftUI Multiline")
                    .accessibilityIdentifier("swiftui-multiline")
            }
            .padding(.horizontal, 12)
            .padding(.top, 4)
            .padding(.bottom, 320)
        }
    }
}
#endif
