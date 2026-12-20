import Foundation

public struct RpcFrame: Sendable {
    public let data: Data

    public init(_ message: RpcMessage) throws {
        data = try JSONEncoder().encode(message)
    }

    public init(id: String, tree: UiGetTreeResult, capacity: Int) throws {
        data = try encodeRpcSuccessResponse(id: id, capacity: capacity, result: tree)
    }

    public static func decode(_ data: Data) throws -> RpcMessage {
        try JSONDecoder().decode(RpcMessage.self, from: data)
    }
}

public extension RpcEvent {
    func decode<T: Decodable>(_ type: T.Type) throws -> T {
        try JSONDecoder().decode(type, from: JSONEncoder().encode(params))
    }
}

public extension RpcRequest {
    func decode<T: Codable>(_ type: T.Type) throws -> T? {
        let fields = params ?? [:]
        let encoded = try JSONEncoder().encode(fields)
        guard let value = try? JSONDecoder().decode(type, from: encoded) else { return nil }
        let roundTrip = try JSONDecoder().decode([String: JsonValue].self, from: JSONEncoder().encode(value))
        return roundTrip == fields ? value : nil
    }
}
