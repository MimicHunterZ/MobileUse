import XCTest

private struct Point: Decodable {
    let x: CGFloat
    let y: CGFloat
    let expected: String
    let operation: String
}

final class TouchTests: XCTestCase {
    enum Failure: Error { case missingPoints, missingOutcome, invalidReceipt, unknownOperation }

    @MainActor
    func testSnapshotPoints() throws {
        guard let file = Bundle(for: Self.self).url(forResource: "points", withExtension: "json") else {
            throw Failure.missingPoints
        }
        let plans = try JSONDecoder().decode([String: [Point]].self, from: Data(contentsOf: file))
        let app = XCUIApplication()
        for name in plans.keys.sorted() {
            app.launchArguments = ["-scenario", name]
            app.launch()
            let outcome = app.staticTexts["outcome"]
            guard outcome.waitForExistence(timeout: 5) else { throw Failure.missingOutcome }
            let origin = app.coordinate(withNormalizedOffset: .zero)
            for point in plans[name, default: []] {
                let expected = point.expected
                let start = origin.withOffset(CGVector(dx: point.x, dy: point.y))
                let operation = point.operation
                if operation == "control" {
                    app.terminate()
                    app.launch()
                    guard outcome.waitForExistence(timeout: 5) else { throw Failure.missingOutcome }
                }
                guard let before = outcome.value as? String, before.hasPrefix("开始") else {
                    throw Failure.invalidReceipt
                }
                let row = app.staticTexts["内容 0"]
                let vertical = operation == "vertical" || operation == "control"
                let initialY = vertical ? row.frame.minY : 0
                let initialHit = vertical && row.isHittable
                switch operation {
                case "tap": start.tap()
                case "double": start.doubleTap()
                case "hold": start.press(forDuration: 0.8)
                case "drag", "holdDrag", "vertical", "control":
                    let offset = vertical ? CGVector(dx: 0, dy: -95) : CGVector(dx: 85, dy: 0)
                    start.press(forDuration: operation == "holdDrag" ? 0.7 : 0.05, thenDragTo: start.withOffset(offset))
                default: throw Failure.unknownOperation
                }
                if name == "gestures" { RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.55)) }
                guard let after = outcome.value as? String, after.hasPrefix(before) else {
                    throw Failure.invalidReceipt
                }
                var observed = after.dropFirst(before.count).split(separator: "、").sorted().joined(separator: "+")
                if vertical {
                    let endY = row.exists ? row.frame.minY : nil
                    let endHit = row.isHittable
                    print("SCROLL|\(operation)|\(initialY)|\(String(describing: endY))|\(initialHit)|\(endHit)|END")
                    if (initialHit && !endHit) || (endY.map { $0 < initialY } ?? false) {
                        observed += observed.isEmpty ? "滚动" : "+滚动"
                    }
                }
                let actual = observed.isEmpty ? "无回调" : observed
                print("HIT|\(name)|\(point.x)|\(point.y)|\(operation)|\(expected)|\(actual)|END")
            }
            app.terminate()
        }
    }
}
