#if DEBUG && (os(macOS) || (os(iOS) && targetEnvironment(simulator)))
import Foundation
#if !MOBILEUSE_SINGLE_MODULE
import MobileUseProtocol
#endif

package func encodeTreeResponse(id: String, result: UiGetTreeResult) throws -> Data {
    let estimated = Int64(max(0, result.maxLocalId ?? 0)).multipliedReportingOverflow(by: 280)
    let clamped = estimated.overflow
        ? ProtocolConstants.maxFrameBytes
        : Int(min(estimated.partialValue, Int64(ProtocolConstants.maxFrameBytes)))
    return try encodeRpcSuccessResponse(
        id: id,
        capacity: max(65536, clamped)
    ) { writer in
        try result.writeJson(to: &writer)
    }
}
#endif
