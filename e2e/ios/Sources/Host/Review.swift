#if REVIEW
import SwiftUI
import UIKit

@main
struct Review: App {
    let scenario = UserDefaults.standard.string(forKey: "scenario")

    var body: some Scene {
        WindowGroup {
            switch scenario {
            case "mixed", "transform":
                Panel(transformed: scenario == "transform", covered: true) { Mixed() }
            case "nested": Nested()
            case "state": Changes()
            case "lazy": Rows()
            case "scroll": Scrolling()
            case "sheet": Presentation()
            case "focus": Editor()
            case "geometry": Geometry()
            case "profile": Profile()
            default: Text("Unknown scenario")
            }
        }
    }
}

@MainActor
private final class Transition: ObservableObject {
    @Published var changed = false
    private let source = DispatchSource.makeSignalSource(signal: SIGUSR1, queue: .main)

    init() {
        signal(SIGUSR1, SIG_IGN)
        source.setEventHandler { [weak self] in self?.changed = true }
        source.resume()
    }
}

private struct Panel<Content: View>: UIViewControllerRepresentable {
    let transformed: Bool
    let covered: Bool
    @ViewBuilder var content: () -> Content

    func makeUIViewController(context: Context) -> UIViewController {
        let parent = UIViewController()
        let child = UIHostingController(rootView: content())
        parent.addChild(child)
        parent.view.addSubview(child.view)
        child.view.layer.anchorPoint = .zero
        child.view.frame = CGRect(x: 16, y: 16, width: 340, height: 570)
        if transformed {
            child.view.transform = CGAffineTransform(rotationAngle: .pi / 36).scaledBy(x: 0.75, y: 1)
        }
        child.didMove(toParent: parent)
        if covered {
            let shield = UIView(frame: CGRect(x: 14, y: 14, width: 102, height: 50))
            shield.backgroundColor = .clear
            parent.view.addSubview(shield)
        }
        return parent
    }

    func updateUIViewController(_ controller: UIViewController, context: Context) {}
}

private struct NativeLabel: UIViewRepresentable {
    let title: String
    func makeUIView(context: Context) -> UILabel {
        let label = UILabel()
        label.backgroundColor = UIColor(red: 0.08, green: 0.45, blue: 0.42, alpha: 1)
        label.textColor = .white
        label.textAlignment = .center
        return label
    }
    func updateUIView(_ label: UILabel, context: Context) { label.text = title }
}

private struct NativeButton: UIViewRepresentable {
    func makeUIView(context: Context) -> UIButton {
        let button = UIButton(type: .system, primaryAction: UIAction(title: "原生按钮") { _ in })
        button.accessibilityIdentifier = "back_btn"
        return button
    }
    func updateUIView(_ button: UIButton, context: Context) {}
}

private struct Mixed: View {
    @State private var name = "alice"
    @State private var enabled = true
    @State private var search = ""
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Button("提交") {}.frame(width: 96, height: 44)
                .background(Color.indigo.opacity(0.12)).accessibilityIdentifier("submit")
            TextField("用户名", text: $name).textFieldStyle(.roundedBorder).accessibilityIdentifier("input")
            Toggle("启用", isOn: $enabled).accessibilityIdentifier("enabled")
            NativeLabel(title: "内嵌原生文本").frame(width: 120, height: 36).accessibilityIdentifier("interop")
            ZStack {
                NativeLabel(title: "重叠原生1").accessibilityIdentifier("overlap1")
                NativeLabel(title: "重叠原生2").accessibilityIdentifier("overlap2")
            }.frame(width: 100, height: 32)
            ScrollView {
                VStack(spacing: 0) {
                    NativeLabel(title: "部分裁剪").frame(width: 140, height: 55).accessibilityIdentifier("partial")
                    Text("裁剪行").accessibilityIdentifier("clipped")
                }
            }.frame(width: 160, height: 40)
            ZStack(alignment: .leading) {
                Text("下层标题").accessibilityIdentifier("under-title")
                ZStack(alignment: .leading) {
                    if search.isEmpty { Text("搜索设置").foregroundColor(.gray).accessibilityIdentifier("search-hint") }
                    TextField("", text: $search).accessibilityIdentifier("overlay-target")
                }.background(Color.white).accessibilityIdentifier("overlay-container")
            }.frame(width: 140, height: 36)
            ScrollView {
                LazyVStack(spacing: 0) {
                    ForEach(0..<20, id: \.self) { i in Text(verbatim: "条目\(i)").frame(height: 30) }
                }
            }.frame(height: 90).accessibilityIdentifier("list")
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

private struct Profile: View {
    @State private var name = "alice"
    @State private var enabled = true
    var body: some View {
        VStack(spacing: 20) {
            Text("正文与描述不同").accessibilityLabel("独立描述").accessibilityIdentifier("a18-described-text")
            TextField("姓名", text: $name).textFieldStyle(.roundedBorder).accessibilityIdentifier("a18-input")
            Button("保存资料") {}.accessibilityIdentifier("save_profile")
            Toggle("允许通知", isOn: $enabled)
            VStack {
                Text("合并语义容器")
                Text("合并子文本").accessibilityIdentifier("a21-merged-child")
            }.accessibilityElement(children: .combine).accessibilityIdentifier("a21-merged")
            Button("没有标识的按钮") { enabled.toggle() }
        }.padding()
    }
}

private struct Nested: View {
    var body: some View {
        VStack {
            Text("外层 SwiftUI")
            NativeButton().frame(width: 180, height: 44)
            Panel(transformed: false, covered: false) {
                VStack {
                    Text("内层 SwiftUI")
                    Button("内层提交") {}.accessibilityIdentifier("a07-inner")
                    NativeLabel(title: "再次嵌入 UIKit").frame(width: 180, height: 42)
                }
            }.frame(height: 590)
        }
    }
}

private struct Changes: View {
    @StateObject private var transition = Transition()
    @State private var active = true
    @State private var count = 0
    func change() {
        active.toggle()
        count += 1
    }
    var body: some View {
        VStack(spacing: 18) {
            Text(verbatim: "当前值：\(count)")
            if active { Text("动态节点：存在") }
            Toggle("允许提交", isOn: $active).accessibilityIdentifier("a16-checked")
            Button("受启用状态控制") {}.disabled(!active).accessibilityIdentifier("a16-action")
            Button("切换节点", action: change)
        }.padding().onChange(of: transition.changed) { _ in
            change()
        }
    }
}

private struct Rows: View {
    @StateObject private var transition = Transition()
    var body: some View {
        ScrollViewReader { proxy in
            VStack {
                Text("懒加载列表")
                ScrollView {
                    LazyVStack(spacing: 0) {
                        ForEach(0..<50, id: \.self) { i in
                            Text(verbatim: "懒加载项 \(i)").frame(height: 48).id(i)
                        }
                    }
                }.frame(height: 240).accessibilityIdentifier("a23-list")
                Button("滚到第 11 行") { proxy.scrollTo(10, anchor: .top) }
            }.onChange(of: transition.changed) { _ in
                proxy.scrollTo(10, anchor: .top)
            }
        }
    }
}

private struct Scrolling: View {
    @StateObject private var transition = Transition()
    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(spacing: 0) {
                    Text("顶部锚点").frame(height: 64)
                    NativeLabel(title: "滚动中的原生节点").frame(width: 240, height: 70)
                    Text("裁剪行").frame(height: 64)
                    Text("下方锚点").frame(height: 64).id(1)
                    NativeLabel(title: "末尾原生节点").frame(width: 210, height: 48)
                }
            }.frame(height: 100).onChange(of: transition.changed) { _ in
                proxy.scrollTo(1, anchor: .top)
            }
        }
    }
}

private struct Presentation: View {
    @StateObject private var transition = Transition()
    @State private var open = false
    var body: some View {
        VStack {
            Text("弹窗背后的节点")
            Button("打开弹窗") { open = true }
        }.sheet(isPresented: $open) {
            VStack {
                Text("SwiftUI Dialog")
                Button("关闭弹窗") { open = false }
            }
        }.onChange(of: transition.changed) { _ in
            open = true
        }
    }
}

private struct Editor: View {
    @StateObject private var transition = Transition()
    @FocusState private var focused: Bool
    @State private var text = "alice"
    var body: some View {
        TextField("获取焦点并输入", text: $text).textFieldStyle(.roundedBorder)
            .focused($focused).padding().onChange(of: transition.changed) { _ in
                focused = true
            }
    }
}

private struct Geometry: View {
    var body: some View {
        VStack(spacing: 32) {
            Button {
            } label: {
                HStack(spacing: 24) {
                    Text("名称").foregroundColor(.blue)
                    Text("详情").foregroundColor(.red)
                }.padding(12)
            }
            .frame(width: 260, height: 72)
            .background(Color.green)
            .accessibilityIdentifier("compound")
            Text("左栏").foregroundColor(.purple).frame(width: 220, alignment: .leading)
            Text("右栏").foregroundColor(.purple).frame(width: 220, alignment: .trailing)
            HStack(spacing: 40) {
                Text("重复").bold()
                Text("重复").italic()
            }
        }
    }
}
#endif
