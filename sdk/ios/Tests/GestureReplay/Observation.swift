import Foundation

// Only values read from the framework belong here. No MobileUse protocol types.
struct Observation: Codable {
    struct Field: Codable {
        let label: String?
        let value: Int
    }
    struct Value: Codable {
        let type: String
        let qualified: String
        var style: String?
        var enumCase: String?
        var wrappedModifier: String?
        var fields: [Field] = []
        var incomplete: String?
        var conforms: [String] = []
        var scalar: String?
        var point: CGPoint?
        var size: CGSize?
        var enabled: Bool?
        var mask: UInt32?
    }
    struct Property: Codable {
        enum Read: Codable {
            case value(Int)
            case unrecorded(String)
            case unavailable
        }
        let name: String
        let read: Read
    }
    struct Element: Codable {
        let flags: UInt32
        let hasAttribute: Bool
        let hasMetadata: Bool
        var value: Int?
        var weakID: Int?
        var resolved: Bool?
        var properties: [Property] = []
        var children: [Int] = []
    }
    struct Layer: Codable {
        let name: String?
        let hidden: Bool
        let opacity: Float
        let frame: CGRect
        let content: Bool
        let delegate: Int?
        let children: [Layer]
    }
    struct Recognizer: Codable {
        let type: String
        let enabled: Bool
        let touchTypes: [Int]
        let scrollPan: Bool
        let scrollPinch: Bool
    }
    struct View: Codable {
        let type: String
        let name: String
        let bounds: CGRect
        let screenRect: CGRect
        let z: CGFloat
        let hidden: Bool
        let alpha: CGFloat
        let clips: Bool
        let interactive: Bool
        let identifier: String?
        let recognizers: [Recognizer]
        let traits: UInt64
        let label: String?
        let hint: String?
        let value: String?
        let windowLevel: CGFloat?
        let scene: String?
        let contentSize: CGSize?
        let insets: [CGFloat]?
        let scrollEnabled: Bool?
        let host: Bool
        let children: [Int]
    }
    struct Controller: Codable {
        let type: String
        let name: String
        let view: Int?
        let framework: Bool
        let children: [Controller]
    }
    var format = 1
    var scenario = "gestures"
    var bundle: String
    var version: String
    var build: String
    var framework: String
    var model: String
    var scale: CGFloat
    var screen: CGRect
    var orientation: Int
    var mask: UInt32
    var windows: [Int] = []
    var controllers: [Controller] = []
    var views: [View] = []
    var layers: [Int: Layer] = [:]
    var graphs: [Int: [Int]] = [:]
    var elements: [Element] = []
    var values: [Value] = []
}
