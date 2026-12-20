import Foundation

package struct RpcFrame: Sendable {
    package let data: Data

    package init(_ message: RpcMessage) throws {
        data = try JSONEncoder().encode(message)
    }

    package init(id: String, tree: UiGetTreeResult, capacity: Int) throws {
        data = try encodeRpcSuccessResponse(id: id, capacity: capacity, result: tree)
    }

    package static func decode(_ data: Data) throws -> RpcMessage {
        try JSONDecoder().decode(RpcMessage.self, from: data)
    }
}

package extension RpcEvent {
    func decodeWelcome() throws -> SessionWelcomeParams {
        try decodePayload(SessionWelcomeParams.self)
    }

    func decodePing() throws -> PingParams {
        try decodePayload(PingParams.self)
    }

    private func decodePayload<T: Decodable>(_ type: T.Type) throws -> T {
        try JSONDecoder().decode(type, from: JSONEncoder().encode(params))
    }
}

package extension RpcRequest {
    func decodeTree() throws -> UiGetTreeParams? {
        try decodePayload(UiGetTreeParams.self)
    }

    func decodeLocate() throws -> UiLocateParams? {
        try decodePayload(UiLocateParams.self)
    }

    func decodeEvalResolve() throws -> IosEvalResolveParams? {
        try decodePayload(IosEvalResolveParams.self)
    }

    func decodeEvalRelease() throws -> IosEvalReleaseParams? {
        try decodePayload(IosEvalReleaseParams.self)
    }

    private func decodePayload<T: Codable>(_ type: T.Type) throws -> T? {
        let fields = params ?? [:]
        let encoded = try JSONEncoder().encode(fields)
        guard let value = try? JSONDecoder().decode(type, from: encoded) else { return nil }
        let roundTrip = try JSONDecoder().decode([String: JsonValue].self, from: JSONEncoder().encode(value))
        return roundTrip == fields ? value : nil
    }
}
