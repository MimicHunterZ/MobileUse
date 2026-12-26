#if DEMO || MIXED
import SwiftUI
import os

private let callbackLog = OSLog(subsystem: "io.github.mimichunterz.mobileuse.demo", category: "TapCase")

func saveCallbacks(_ events: [String]) {
    if let latest = events.last {
        os_log("call %{public}@", log: callbackLog, type: .default, latest)
    }
    let file = FileManager.default.temporaryDirectory.appendingPathComponent("callbacks-\(getpid())")
    try! events.joined(separator: "、").write(to: file, atomically: true, encoding: .utf8)
}
#endif

#if DEMO

struct Interactions: View {
    let scenario: String

    var body: some View {
        switch scenario {
        case "overlay": Overlap()
        case "layers": Layers()
        case "regions": Regions()
        case "shapes": CustomShapes()
        case "gestures": GestureArena()
        case "transforms": TransformGestures()
        default: Text("Unknown scenario")
        }
    }
}

private struct EventReceipt: View {
    let events: [String]

    var body: some View {
        Text(verbatim: events.last ?? "等待操作")
            .accessibilityValue(Text(verbatim: (["开始"] + events).joined(separator: "、")))
            .accessibilityIdentifier("outcome")
            .onChange(of: events, perform: saveCallbacks)
    }
}

struct Overlap: View {
    @State private var events: [String] = []

    var body: some View {
        VStack {
            EventReceipt(events: events)
            ZStack {
                Button("底层按钮") { events.append("底层按钮") }
                    .frame(width: 180, height: 64).accessibilityIdentifier("overlay-under")
                Button("上层按钮") { events.append("上层按钮") }
                    .padding().background(Color.yellow).accessibilityIdentifier("overlay-over")
            }
        }
    }
}

struct Layers: View {
    @State private var events: [String] = []

    var body: some View {
        VStack(spacing: 20) {
            EventReceipt(events: events)
            ZStack {
                Button("先声明") { events.append("先声明") }.zIndex(2).accessibilityIdentifier("raised")
                Button("后声明") { events.append("后声明") }.accessibilityIdentifier("lowered")
            }
            ZStack {
                Button("穿透底层") { events.append("穿透底层") }.accessibilityIdentifier("pass-base")
                Button("穿透上层") { events.append("穿透上层") }.allowsHitTesting(false).accessibilityIdentifier("pass-top")
            }
            ZStack(alignment: .trailing) {
                Button("左侧按钮") { events.append("左侧按钮") }.frame(width: 240, alignment: .leading).accessibilityIdentifier("wide")
                Button("右侧按钮") { events.append("右侧按钮") }.accessibilityIdentifier("edge")
            }
            ZStack {
                Button("装饰下方") { events.append("装饰下方") }.accessibilityIdentifier("decoration-base")
                Rectangle().fill(.orange).frame(width: 42, height: 24).allowsHitTesting(false)
            }
        }
    }
}

struct Regions: View {
    @State private var events: [String] = []

    private func button(_ title: String, width: CGFloat, height: CGFloat = 48, color: Color) -> some View {
        Button {
            events.append(title)
        } label: {
            Text(verbatim: title)
                .frame(width: width, height: height)
                .background(color)
                .contentShape(Rectangle())
        }.buttonStyle(.plain)
    }

    var body: some View {
        VStack(spacing: 22) {
            EventReceipt(events: events)
            ZStack {
                button("中央下方", width: 240, color: .mint)
                button("中央", width: 80, color: .orange)
            }
            ZStack(alignment: .trailing) {
                button("边缘下方", width: 240, color: .mint)
                button("边缘", width: 72, color: .orange)
            }
            ZStack {
                button("联合下方", width: 240, color: .mint)
                HStack(spacing: 0) {
                    button("左半", width: 120, color: .orange)
                    button("右半", width: 120, color: .yellow)
                }
            }
            ZStack {
                button("孔洞下方", width: 240, color: .mint)
                VStack(spacing: 0) {
                    button("顶", width: 240, height: 12, color: .orange)
                    HStack(spacing: 120) {
                        button("左", width: 60, height: 24, color: .orange)
                        button("右", width: 60, height: 24, color: .orange)
                    }
                    button("底", width: 240, height: 12, color: .orange)
                }
            }
            ZStack {
                button("圆形下方", width: 120, height: 72, color: .mint)
                Button {
                    events.append("圆心")
                } label: {
                    Text("圆心").frame(width: 120, height: 72)
                        .background(Circle().fill(Color.orange))
                        .contentShape(Circle())
                }.buttonStyle(.plain)
            }
            ZStack {
                button("窄条下方", width: 240, color: .mint)
                button("窄条上方", width: 228, color: .orange)
            }
        }
    }
}

struct Diamond: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        path.move(to: CGPoint(x: rect.midX, y: rect.minY))
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.midY))
        path.addLine(to: CGPoint(x: rect.midX, y: rect.maxY))
        path.addLine(to: CGPoint(x: rect.minX, y: rect.midY))
        path.closeSubpath()
        return path
    }
}

struct Ring: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path(ellipseIn: rect)
        path.addEllipse(in: rect.insetBy(dx: rect.width / 4, dy: rect.height / 4))
        return path
    }
}

struct Wave: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        path.move(to: CGPoint(x: rect.minX, y: rect.midY))
        path.addCurve(
            to: CGPoint(x: rect.maxX, y: rect.midY),
            control1: CGPoint(x: rect.midX, y: rect.minY - rect.height / 2),
            control2: CGPoint(x: rect.midX, y: rect.maxY + rect.height / 2)
        )
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
        path.addLine(to: CGPoint(x: rect.minX, y: rect.maxY))
        path.closeSubpath()
        return path
    }
}

struct CustomShapes: View {
    @State private var events: [String] = []

    private func row<S: Shape>(_ title: String, shape: S, evenOdd: Bool) -> some View {
        VStack(spacing: 4) {
            Text(verbatim: title)
            ZStack {
                Button { events.append(title + "底层") } label: {
                    Color.mint.frame(width: 240, height: 80).contentShape(Rectangle())
                }.accessibilityIdentifier(title + "-base")
                Button { events.append(title + "上层") } label: {
                    shape.fill(Color.orange, style: FillStyle(eoFill: evenOdd))
                        .frame(width: 240, height: 80).contentShape(shape, eoFill: evenOdd)
                }.accessibilityIdentifier(title + "-shape")
            }.buttonStyle(.plain)
        }
    }

    var body: some View {
        VStack(spacing: 16) {
            EventReceipt(events: events)
            row("菱形", shape: Diamond(), evenOdd: false)
            row("奇偶环", shape: Ring(), evenOdd: true)
            row("非零环", shape: Ring(), evenOdd: false)
            row("曲线", shape: Wave(), evenOdd: false)
            ScrollView(.horizontal) {
                row("裁剪", shape: Diamond(), evenOdd: false)
            }.frame(width: 120, height: 110)
        }
    }
}

private struct TransformGestures: View {
    @State private var events: [String] = []

    var body: some View {
        VStack(spacing: 25) {
            EventReceipt(events: events)
            Text("缩放").gesture(MagnificationGesture(minimumScaleDelta: 0.25).onChanged { _ in events.append("缩放") })
            Text("旋转").gesture(RotationGesture(minimumAngleDelta: .radians(0.5)).onChanged { _ in events.append("旋转") })
            Text("组合").gesture(
                MagnificationGesture().simultaneously(with: RotationGesture()).onEnded { value in
                    if value.first != nil && value.second != nil { events.append("组合") }
                }
            )
            ZStack {
                Button("下层") { events.append("下层") }
                Toggle("开关", isOn: .constant(true))
            }.frame(width: 220)
            Text("擦除").gesture(AnyGesture(TapGesture(count: 2)).onEnded { events.append("擦除") })
            if #available(iOS 16, *) {
                Text("空间").gesture(SpatialTapGesture(count: 2).onEnded { _ in events.append("空间") })
            }
            if #available(iOS 17, *) {
                Text("缩放2").gesture(MagnifyGesture(minimumScaleDelta: 0.25).onChanged { _ in events.append("缩放2") })
                Text("旋转2").gesture(RotateGesture(minimumAngleDelta: .radians(0.5)).onChanged { _ in events.append("旋转2") })
            }
        }
    }
}

struct GestureArena: View {
    @State private var events: [String] = []

    private func tile(_ title: String) -> some View {
        Text(verbatim: title).frame(width: 260, height: 44)
            .background(Color.indigo.opacity(0.13)).contentShape(Rectangle())
    }

    private func child() -> some View {
        tile("子视图点击").onTapGesture { events.append("子点击") }
    }

    var body: some View {
        VStack(spacing: 10) {
            EventReceipt(events: events)
            VStack { child() }.highPriorityGesture(TapGesture().onEnded { events.append("父优先") })
                .accessibilityIdentifier("priority")
            VStack { child() }.simultaneousGesture(TapGesture().onEnded { events.append("父同时") })
                .accessibilityIdentifier("simultaneous")
            tile("双击优先").gesture(
                TapGesture(count: 2).exclusively(before: TapGesture()).onEnded { value in
                    switch value {
                    case .first: events.append("双击")
                    case .second: events.append("单击")
                    }
                }
            ).accessibilityIdentifier("exclusive")
            tile("长按或轻点").gesture(
                LongPressGesture(minimumDuration: 0.4).exclusively(before: TapGesture()).onEnded { value in
                    switch value {
                    case .first: events.append("长按")
                    case .second: events.append("轻点")
                    }
                }
            ).accessibilityIdentifier("press")
            tile("长按后拖动").gesture(
                LongPressGesture(minimumDuration: 0.35).sequenced(before: DragGesture(minimumDistance: 12))
                    .onEnded { value in
                        if case .second(true, .some) = value { events.append("长按拖动") }
                    }
            ).accessibilityIdentifier("sequence")
            tile("点击或拖动").gesture(
                DragGesture(minimumDistance: 15).exclusively(before: TapGesture()).onEnded { value in
                    switch value {
                    case .first: events.append("拖动")
                    case .second: events.append("点击")
                    }
                }
            ).accessibilityIdentifier("drag")
            ScrollView {
                VStack(spacing: 0) {
                    tile("可滚动区域").simultaneousGesture(
                        DragGesture(minimumDistance: 12).onEnded { value in
                            events.append(abs(value.translation.width) > abs(value.translation.height) ? "横拖" : "纵拖")
                        }
                    ).accessibilityIdentifier("scroll-drag")
                    ForEach(0..<8, id: \.self) { i in
                        Text(verbatim: "内容 \(i)").frame(height: 48)
                    }
                }
            }.frame(width: 260, height: 105)
        }
    }
}
#endif
