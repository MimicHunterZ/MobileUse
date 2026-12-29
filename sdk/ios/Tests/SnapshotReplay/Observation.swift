import Foundation

// Only values read from the framework belong here. No MobileUse protocol types.
struct Observation: Codable {
    // Frames share identifiers, never object addresses, within one Demo process.
    struct Step: Codable {
        let session: String
        let index: Int
        let name: String
        let elapsedNs: UInt64
        var before: [Int: Bool] = [:]
        var validation: [Int: Bool] = [:]
    }
    struct Localization: Codable {
        let locale: String
        let resources: [String]
    }
    struct UIKitFlags: Codable {
        let button, link, notEnabled, selected: UInt64
        let primary, touchUpInside: UInt
    }
    struct Native: Codable {
        let element: Bool
        let labelText: String?
        let title: String?
        let titleLabel: Int?
        let enabled: Bool?
        let selected: Bool?
        let events: UInt?
        let transform: CGAffineTransform
        let screenOrigin: CGPoint
        let projections: [Projection]
        let hosts: [Int: CGRect]
        let methods: [Int]
        let baseMethods: [Int]
        var hits: [Hit] = []
    }
    struct Hit: Codable {
        let projection: Projection
        let receiver: Int?
    }
    struct Projection: Codable, Equatable {
        let local: CGPoint
        let screen: CGPoint
    }
    struct Field: Codable {
        let label: String?
        let value: Int
    }
    struct Value: Codable {
        let type: String
        let qualified: String
        var typeID: Int?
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
        var identity: Int?
        var native: Native?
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
        var identity: Int?
        let type: String
        let name: String
        let view: Int?
        let framework: Bool
        let children: [Controller]
    }
    var format = 1
    var scenario: String
    var step: Step?
    var localization: Localization?
    var flags: UIKitFlags?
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
