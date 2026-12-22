#if DEBUG && os(macOS)
import Darwin
import Foundation
import MobileUseCore
import MobileUseProtocol
@testable import MobileUseTransport
import Testing

struct SimulatorTestClient: Sendable {
    let fd: Int32

    init(port: UInt16) throws {
        let socket = socket(AF_INET, SOCK_STREAM, 0)
        guard socket >= 0 else { throw POSIXError(.EIO) }
        var timeout = timeval(tv_sec: 5, tv_usec: 0)
        setsockopt(socket, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout.size(ofValue: timeout)))
        var address = sockaddr_in()
        address.sin_family = sa_family_t(AF_INET)
        address.sin_port = port.bigEndian
        address.sin_addr.s_addr = INADDR_LOOPBACK.bigEndian
        let result = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                connect(socket, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        guard result == 0 else {
            Darwin.close(socket)
            throw POSIXError(.ECONNREFUSED)
        }
        fd = socket
    }

    func close() {
        Darwin.close(fd)
    }

    func send(_ data: Data) throws {
        let sent = data.withUnsafeBytes { Darwin.send(fd, $0.baseAddress, data.count, 0) }
        try #require(sent == data.count)
    }

    func send(_ message: RpcMessage) throws {
        try send(Self.frame(message))
    }

    private func receiveSync(_ count: Int) throws -> Data {
        var data = Data(count: count)
        let size = data.withUnsafeMutableBytes { recv(fd, $0.baseAddress, count, MSG_WAITALL) }
        try #require(size == count)
        return data
    }

    func readMessage() async throws -> RpcMessage {
        // Offload blocking recv so concurrent Swift Testing tasks never starve the cooperative thread pool.
        try await withCheckedThrowingContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                do {
                    let size = try self.receiveSync(4).reduce(0) { ($0 << 8) | Int($1) }
                    try #require(size > 0 && size <= ProtocolConstants.maxFrameBytes)
                    let message = try GeneratedWireCodec.decodeMessage(self.receiveSync(size))
                    continuation.resume(returning: message)
                } catch {
                    continuation.resume(throwing: error)
                }
            }
        }
    }

    func expectDisconnect() async {
        let (length, code): (Int, Int32) = await withCheckedContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                var byte: UInt8 = 0
                let length = recv(self.fd, &byte, 1, 0)
                continuation.resume(returning: (length, errno))
            }
        }
        #expect(length == 0 || (length == -1 && code == ECONNRESET))
    }

    static func frame(_ json: String) -> Data {
        var length = UInt32(json.utf8.count).bigEndian
        return withUnsafeBytes(of: &length) { Data($0) } + Data(json.utf8)
    }

    static func frame(_ message: RpcMessage) throws -> Data {
        let payload = try GeneratedWireCodec.encodeMessage(message)
        var length = UInt32(payload.count).bigEndian
        return withUnsafeBytes(of: &length) { Data($0) } + payload
    }

    static func welcomeFrame() throws -> Data {
        let welcome = SessionWelcomeParams(
            protocol: ProtocolConstants.protocolVersion, daemonVersion: "1", sessionId: "s"
        )
        guard case .object(let params) = GeneratedWireCodec.encodeSessionWelcomeParams(welcome) else {
            throw ProtocolDecodeError("Expected object")
        }
        return try frame(.event(.init(method: ProtocolMethods.sessionWelcome, params: params)))
    }

    static func startServer(
        _ server: SimulatorServer,
        sdk: SdkInfo,
        app: AppInfo,
        device: DeviceInfo,
        screen: ScreenInfo
    ) async throws -> UInt16 {
        let (ports, continuation) = AsyncStream<UInt16>.makeStream()
        server.start(sdk: sdk, app: app, device: device, screen: screen) {
            continuation.yield($0)
        }
        var iterator = ports.makeAsyncIterator()
        let port = await iterator.next()
        return try #require(port)
    }

    static func startServer(_ server: SimulatorServer, hello: SessionHelloParams) async throws -> UInt16 {
        try await startServer(server, sdk: hello.sdk, app: hello.app, device: hello.device, screen: hello.screen)
    }
}
#endif
