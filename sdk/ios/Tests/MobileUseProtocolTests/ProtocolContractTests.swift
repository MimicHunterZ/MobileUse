import Foundation
import Testing
@testable import MobileUseProtocol

@Test func roundTripsDistinctRpcMessageKinds() throws {
    let messages: [RpcMessage] = [
        .request(RpcRequest(id: "1", method: ProtocolMethods.uiGetTree)),
        .successResponse(RpcSuccessResponse(id: "1", result: .null)),
        .errorResponse(RpcErrorResponse(id: "1", error: RpcError(code: .notFound, message: "missing"))),
        .cancel(RpcCancel(id: "1")),
        .event(RpcEvent(method: ProtocolMethods.ping)),
    ]
    for message in messages {
        let data = try JSONEncoder().encode(message)
        let decoded = try JSONDecoder().decode(RpcMessage.self, from: data)
        #expect(decoded == message)
    }
}

@Test func encodesTypedActionParamsToJsonValueAndCodable() throws {
    #expect(ActionParams().isEmpty)
    let params = ActionParams(
        longClick: LongClickActionParams(minimumDurationMs: 500),
        drag: DragActionParams(axis: .horizontal, minimumDistance: 24),
        longPressDrag: LongPressDragActionParams(minimumDurationMs: 350, minimumDistance: 36),
        swipe: SwipeActionParams(direction: .left)
    )
    #expect(!params.isEmpty)
    let encodedJsonValue = try JSONEncoder().encode(params.jsonValue)
    let decoded = try JSONDecoder().decode(ActionParams.self, from: encodedJsonValue)
    #expect(decoded == params)
}
