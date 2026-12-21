#if DEBUG && (os(macOS) || (os(iOS) && targetEnvironment(simulator)))
import Foundation
#if !MOBILEUSE_SINGLE_MODULE
import MobileUseProtocol
#endif

internal func encodeTreeResponse(id: String, result: UiGetTreeResult, nodeCount: Int) throws -> RpcFrame {
    let estimated = Int64(nodeCount).multipliedReportingOverflow(by: 280)
    let clamped = estimated.overflow
        ? ProtocolConstants.maxFrameBytes
        : Int(min(estimated.partialValue, Int64(ProtocolConstants.maxFrameBytes)))
    return try RpcFrame(id: id, tree: result, capacity: max(65536, clamped))
}
#endif
