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
    #expect(ActionParams().jsonValue == .object([:]))
    let params = ActionParams(
        longClick: LongClickActionParams(minimumDurationMs: 500),
        drag: DragActionParams(axis: .horizontal, minimumDistance: 24),
        longPressDrag: LongPressDragActionParams(minimumDurationMs: 350, minimumDistance: 36),
        swipe: SwipeActionParams(direction: .left)
    )
    let encodedJsonValue = try JSONEncoder().encode(params.jsonValue)
    let decoded = try JSONDecoder().decode(ActionParams.self, from: encodedJsonValue)
    #expect(decoded == params)
}

@Test func encodesGeneratedProtocolTypesToJsonValue() throws {
    let handle = EvalHandle(handle: "obj_0123456789abcdef0123456789abcdef", type: "Demo.Item")
    let decodedHandle = try JSONDecoder().decode(
        EvalHandle.self,
        from: try JSONEncoder().encode(handle.jsonValue)
    )
    #expect(decodedHandle == handle)

    let summary = EvalValueSummary(type: "Demo.State", description: "State(count: 2)")
    let decodedSummary = try JSONDecoder().decode(
        EvalValueSummary.self,
        from: try JSONEncoder().encode(summary.jsonValue)
    )
    #expect(decodedSummary == summary)

    let hitPath = HitPath(
        clip: Rect(x: 1, y: 2, width: 30, height: 40),
        evenOdd: true,
        elements: [.m(HitPathM(coords: [1, 2])), .z(HitPathZ(coords: []))]
    )
    let decodedHitPath = try JSONDecoder().decode(
        HitPath.self,
        from: try JSONEncoder().encode(hitPath.jsonValue)
    )
    #expect(decodedHitPath == hitPath)

    let touch = TouchGeometry(clip: Rect(x: 0, y: 0, width: 10, height: 20), clipsChildren: true)
    let decodedTouch = try JSONDecoder().decode(
        TouchGeometry.self,
        from: try JSONEncoder().encode(touch.jsonValue)
    )
    #expect(decodedTouch == touch)

    let window = TouchWindow(displayId: 0, touchable: true)
    let decodedWindow = try JSONDecoder().decode(
        TouchWindow.self,
        from: try JSONEncoder().encode(window.jsonValue)
    )
    #expect(decodedWindow == window)
}
