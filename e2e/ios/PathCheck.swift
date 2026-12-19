import SwiftUI

private struct Sample: Decodable {
    struct Element: Decodable {
        let verb: String
        let coords: [CGFloat]
    }

    struct Clip: Decodable {
        let x, y, width, height: CGFloat
    }

    let elements: [Element]
    let clip: Clip
    let evenOdd: Bool
    let x, y: CGFloat

    func contains() -> Bool {
        let point = CGPoint(x: x, y: y)
        guard CGRect(x: clip.x, y: clip.y, width: clip.width, height: clip.height).contains(point) else { return false }
        var path = Path()
        for element in elements {
            let c = element.coords
            func p(_ offset: Int) -> CGPoint { CGPoint(x: c[offset], y: c[offset + 1]) }
            switch element.verb {
            case "M": path.move(to: p(0))
            case "L": path.addLine(to: p(0))
            case "Q": path.addQuadCurve(to: p(2), control: p(0))
            case "C": path.addCurve(to: p(4), control1: p(0), control2: p(2))
            case "Z": path.closeSubpath()
            default: fatalError("Unknown path verb")
            }
        }
        return path.cgPath.contains(point, using: evenOdd ? .evenOdd : .winding)
    }
}

private let samples = try JSONDecoder().decode([Sample].self, from: FileHandle.standardInput.readDataToEndOfFile())
FileHandle.standardOutput.write(try JSONEncoder().encode(samples.map { $0.contains() }))
