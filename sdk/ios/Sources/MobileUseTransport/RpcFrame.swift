import Foundation
#if !MOBILEUSE_SINGLE_MODULE
import MobileUseProtocol
#endif

internal struct RpcFrame: Sendable {
    internal let data: Data

    internal init(_ message: RpcMessage) throws {
        data = try GeneratedWireCodec.encodeMessage(message)
    }

    internal init(id: String, tree: UiGetTreeResult, capacity: Int) throws {
        data = try GeneratedWireCodec.encodeRpcSuccessResponse(id: id, capacity: capacity, result: tree)
    }

    internal static func decode(_ data: Data) throws -> RpcMessage {
        try GeneratedWireCodec.decodeMessage(data)
    }
}
