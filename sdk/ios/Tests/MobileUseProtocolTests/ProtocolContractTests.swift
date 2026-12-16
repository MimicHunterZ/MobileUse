import Foundation
import Testing
@testable import MobileUseProtocol

private struct ContractFixture: Codable {
    let rpcMessages: [RpcMessage]
    let sessionHello: SessionHelloParams
    let uiGetTreeResult: UiGetTreeResult
}

private func loadFixtureData() throws -> Data {
    let testFile = URL(fileURLWithPath: #filePath)
    // sdk/ios/Tests/MobileUseProtocolTests/ProtocolContractTests.swift -> repo root
    let repoRoot = testFile
        .deletingLastPathComponent()
        .deletingLastPathComponent()
        .deletingLastPathComponent()
        .deletingLastPathComponent()
        .deletingLastPathComponent()
    let fixtureURL = repoRoot.appendingPathComponent("protocol/fixtures/contract.json")
    return try Data(contentsOf: fixtureURL)
}

@Test func roundTripsRpcMessagesIncludingNullResultVsCancel() throws {
    let data = try loadFixtureData()
    let decoder = JSONDecoder()
    let encoder = JSONEncoder()
    let fixture = try decoder.decode(ContractFixture.self, from: data)

    #expect(fixture.rpcMessages.count == 6)

    if case .request(let req) = fixture.rpcMessages[0] {
        #expect(req.method == "ui.getTree")
    } else {
        Issue.record("Expected request at index 0")
    }

    if case .successResponse(let res) = fixture.rpcMessages[2] {
        #expect(res.id == "req-null")
        #expect(res.result == .null)
    } else {
        Issue.record("Expected successResponse(null) at index 2")
    }

    if case .cancel(let cancel) = fixture.rpcMessages[4] {
        #expect(cancel.id == "req-3")
    } else {
        Issue.record("Expected cancel at index 4")
    }

    for (idx, msg) in fixture.rpcMessages.enumerated() {
        let encoded = try encoder.encode(msg)
        let reparsed = try decoder.decode(RpcMessage.self, from: encoded)
        #expect(reparsed == msg, "Round-trip mismatch at index \(idx)")
    }
}

@Test func roundTripsSessionHello() throws {
    let data = try loadFixtureData()
    let decoder = JSONDecoder()
    let encoder = JSONEncoder()
    let fixture = try decoder.decode(ContractFixture.self, from: data)

    #expect(fixture.sessionHello.protocol == ProtocolConstants.protocolVersion)
    #expect(fixture.sessionHello.sdk.platform == .android)
    #expect(fixture.sessionHello.device.simulatorUdid == nil)

    let encoded = try encoder.encode(fixture.sessionHello)
    let reparsed = try decoder.decode(SessionHelloParams.self, from: encoded)
    #expect(reparsed == fixture.sessionHello)
}

@Test func roundTripsUiGetTreeResult() throws {
    let data = try loadFixtureData()
    let decoder = JSONDecoder()
    let encoder = JSONEncoder()
    let fixture = try decoder.decode(ContractFixture.self, from: data)

    let children = fixture.uiGetTreeResult.roots.first?.children ?? []
    #expect(children.count == 4)

    if case .hidden = children[1].visibility {
        // ok
    } else {
        Issue.record("Expected hidden visibility")
    }

    if case .offscreen(let offscreen) = children[2].visibility {
        #expect(offscreen.direction == .below)
    } else {
        Issue.record("Expected offscreen visibility")
    }

    if case .blocked(let blocked) = children[3].visibility {
        #expect(blocked.byId == 30)
        #expect(blocked.inferred == true)
    } else {
        Issue.record("Expected blocked visibility")
    }

    let encoded = try encoder.encode(fixture.uiGetTreeResult)
    let reparsed = try decoder.decode(UiGetTreeResult.self, from: encoded)
    #expect(reparsed == fixture.uiGetTreeResult)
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
