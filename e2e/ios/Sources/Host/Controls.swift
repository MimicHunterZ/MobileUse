#if CONTROLS
import UIKit

private final class Card: UIControl {}

private final class Hold: UILongPressGestureRecognizer {}

private final class TouchPad: UIView, UIGestureRecognizerDelegate {
    @objc func touched() { fatalError("Snapshot triggered a gesture") }
}

private final class Rows: UITableView, UITableViewDataSource {
    private var created = 0

    override var accessibilityValue: String? {
        get { String(created) }
        set { fatalError() }
    }

    func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { 500 }

    func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        created += 1
        let cell = UITableViewCell()
        cell.accessibilityIdentifier = "row-\(indexPath.row)"
        return cell
    }
}

private final class IndexedContainer: UIView {
    var elements: [NSObject] = []

    override func accessibilityElementCount() -> Int { elements.count }

    override func accessibilityElement(at index: Int) -> Any? { elements[index] }

    override func index(ofAccessibilityElement element: Any) -> Int {
        elements.firstIndex { $0 === element as AnyObject } ?? NSNotFound
    }
}

private final class Group: UIAccessibilityElement {
    var item: UIAccessibilityElement?
    override var accessibilityElements: [Any]? {
        get { [self, item].compactMap { $0 } }
        set { fatalError() }
    }
}

@MainActor
func addControls(to root: UIView) {
    for name in [UIResponder.keyboardWillShowNotification, UITextField.textDidBeginEditingNotification,
                 UITextView.textDidBeginEditingNotification] {
        _ = NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { _ in
            fatalError("Snapshot changed input focus or presented the keyboard")
        }
    }

    func add(_ view: UIView, _ id: String, _ x: CGFloat, _ y: CGFloat, _ width: CGFloat, _ height: CGFloat) {
        view.accessibilityIdentifier = id
        view.frame = CGRect(x: x, y: y, width: width, height: height)
        root.addSubview(view)
    }

    let title = UILabel()
    title.text = "Invoices"
    title.accessibilityLabel = "Invoice history"
    title.accessibilityHint = "Recent activity"
    title.accessibilityValue = "Two items"
    add(title, "title", 16, 60, 130, 32)
    let off = UISwitch()
    off.isEnabled = false
    add(off, "off", 162, 60, 60, 32)
    let on = UISwitch()
    on.isOn = true
    add(on, "on", 240, 60, 60, 32)

    let field = UITextField()
    field.placeholder = "Reference"
    field.text = "Draft"
    add(field, "field", 16, 98, 130, 32)
    let disabled = UITextField()
    disabled.placeholder = "Unavailable"
    disabled.isEnabled = false
    add(disabled, "disabled", 162, 98, 140, 32)
    let editor = UITextView()
    editor.text = "Notes"
    add(editor, "editor", 16, 138, 130, 40)
    let readOnly = UITextView()
    readOnly.text = "Read only"
    readOnly.isEditable = false
    add(readOnly, "read-only", 162, 138, 140, 40)
    let secret = UITextField()
    secret.isSecureTextEntry = true
    secret.text = "HiddenPhrase"
    secret.accessibilityValue = secret.text
    add(secret, "secure", 16, 180, 130, 32)

    let card = Card()
    card.isAccessibilityElement = true
    card.isSelected = true
    card.accessibilityLabel = "Product"
    card.accessibilityTraits = .button
    card.addAction(UIAction { _ in }, for: .touchUpInside)
    add(card, "product", 16, 218, 260, 44)
    let wrapper = UIView(frame: card.bounds)
    wrapper.accessibilityIdentifier = "wrapper"
    wrapper.accessibilityTraits = .button
    card.addSubview(wrapper)
    let favorite = UIButton(type: .system)
    favorite.frame = CGRect(x: 155, y: 0, width: 100, height: 44)
    favorite.accessibilityIdentifier = "favorite"
    favorite.setTitle("Favorite", for: .normal)
    favorite.addAction(UIAction { _ in }, for: .primaryActionTriggered)
    wrapper.addSubview(favorite)

    let gesture = TouchPad()
    gesture.accessibilityLabel = "Touch"
    let hold = Hold(target: gesture, action: #selector(TouchPad.touched))
    hold.delegate = gesture
    gesture.addGestureRecognizer(UITapGestureRecognizer(target: gesture, action: #selector(TouchPad.touched)))
    gesture.addGestureRecognizer(hold)
    let double = UITapGestureRecognizer(target: gesture, action: #selector(TouchPad.touched))
    double.numberOfTapsRequired = 2
    let swipe = UISwipeGestureRecognizer(target: gesture, action: #selector(TouchPad.touched))
    swipe.direction = .left
    gesture.addGestureRecognizer(double)
    gesture.addGestureRecognizer(swipe)
    let pan = UIPanGestureRecognizer(target: gesture, action: #selector(TouchPad.touched))
    pan.delegate = gesture
    gesture.addGestureRecognizer(pan)
    gesture.addGestureRecognizer(UIPinchGestureRecognizer(target: gesture, action: #selector(TouchPad.touched)))
    gesture.addGestureRecognizer(UIRotationGestureRecognizer(target: gesture, action: #selector(TouchPad.touched)))
    add(gesture, "gesture", 162, 180, 140, 32)
    let passive = UIControl()
    let inactive = UIPanGestureRecognizer(target: gesture, action: #selector(TouchPad.touched))
    inactive.isEnabled = false
    passive.addGestureRecognizer(inactive)
    passive.addAction(UIAction { _ in }, for: .valueChanged)
    add(passive, "passive", 16, 270, 100, 38)
    let short = UIScrollView()
    double.delegate = short.panGestureRecognizer.delegate
    precondition(double.delegate != nil)
    short.contentInsetAdjustmentBehavior = .never
    short.contentSize = CGSize(width: 100, height: 24)
    add(short, "short", 162, 270, 120, 38)

    let scroll = UIScrollView()
    scroll.contentInsetAdjustmentBehavior = .never
    scroll.contentSize = CGSize(width: 130, height: 400)
    add(scroll, "scroll", 20, 320, 130, 150)
    scroll.contentOffset.y = 80
    let canvas = UIView(frame: CGRect(x: 12, y: 100, width: 108, height: 95))
    canvas.accessibilityIdentifier = "canvas"
    scroll.addSubview(canvas)
    let real = UILabel(frame: CGRect(x: 0, y: 32, width: 96, height: 28))
    real.text = "Mounted"
    real.accessibilityIdentifier = "mounted"
    canvas.addSubview(real)
    let virtual = UIAccessibilityElement(accessibilityContainer: canvas)
    virtual.accessibilityIdentifier = "painted"
    virtual.accessibilityLabel = "Painted action"
    virtual.accessibilityHint = "Open chart"
    virtual.accessibilityValue = "Quarter 4"
    virtual.accessibilityTraits = [.button, .selected]
    virtual.accessibilityFrameInContainerSpace = CGRect(x: 1, y: 2, width: 72, height: 20)
    canvas.accessibilityElements = [real, virtual, virtual]

    let dynamic = IndexedContainer()
    add(dynamic, "dynamic", 16, 482, 200, 78)
    let group = Group(accessibilityContainer: dynamic)
    group.isAccessibilityElement = false
    group.accessibilityIdentifier = "group"
    group.accessibilityFrameInContainerSpace = CGRect(x: 6, y: 10, width: 168, height: 50)
    let nested = UIAccessibilityElement(accessibilityContainer: group)
    nested.accessibilityIdentifier = "nested"
    nested.accessibilityLabel = "Same label"
    nested.accessibilityTraits = [.button, .notEnabled]
    nested.accessibilityFrameInContainerSpace = CGRect(x: 3, y: 4, width: 90, height: 24)
    group.item = nested
    let peer = UIAccessibilityElement(accessibilityContainer: dynamic)
    peer.accessibilityIdentifier = "peer"
    peer.accessibilityLabel = nested.accessibilityLabel
    peer.accessibilityFrameInContainerSpace = CGRect(x: 9, y: 14, width: 90, height: 24)
    let unplaced = Group(accessibilityContainer: dynamic)
    unplaced.accessibilityIdentifier = "unplaced"
    unplaced.accessibilityLabel = "Unplaced action"
    unplaced.accessibilityTraits = .button
    unplaced.accessibilityFrame = .null
    let positioned = UIAccessibilityElement(accessibilityContainer: unplaced)
    positioned.accessibilityIdentifier = "positioned"
    positioned.accessibilityFrame = CGRect(x: 40, y: 540, width: 60, height: 15)
    unplaced.item = positioned
    dynamic.elements = [group, group, peer, virtual, unplaced]

    let rows = Rows()
    rows.dataSource = rows
    rows.isPrefetchingEnabled = false
    rows.rowHeight = 44
    add(rows, "rows", 232, 320, 80, 132)
}
#endif
