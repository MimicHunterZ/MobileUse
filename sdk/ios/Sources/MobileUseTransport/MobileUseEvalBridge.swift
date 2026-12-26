#if DEBUG && (!os(iOS) || targetEnvironment(simulator))
import Foundation
#if !MOBILEUSE_SINGLE_MODULE
import MobileUseProtocol
#endif

public enum MobileUseEvalBridge {
    internal static let workerThreadName = ProtocolConstants.iosEvalWorkerThreadName

    private struct InvalidSessionError: Error, CustomDebugStringConvertible {
        let session: Int

        var debugDescription: String {
            "Invalid or closed eval session: \(session)"
        }
    }

    private final class WeakObjects {
        weak var value: SessionObjects?

        init(_ value: SessionObjects) {
            self.value = value
        }
    }

    private struct BufferSlot {
        var ptr: UnsafeMutableRawPointer?
        var capacity = 0
    }

    private enum ResultTag: String {
        case ok = "OK"
        case err = "ERR"
    }

    private struct BufferDescriptor {
        let tag: ResultTag
        let address: UInt
        let byteCount: Int

        var wireValue: String {
            "\(tag.rawValue):\(address):\(byteCount)"
        }
    }

    private static let lock = NSLock()
    nonisolated(unsafe) private static var nextSessionId = 0
    nonisolated(unsafe) private static var sessions: [Int: WeakObjects] = [:]
    nonisolated(unsafe) private static var bufferRing = Array(repeating: BufferSlot(), count: 2)
    nonisolated(unsafe) private static var bufferIndex = 0
    private static let workerStarted: Void = {
        let ready = DispatchSemaphore(value: 0)
        let thread = Thread {
            evalWorkerEntryPoint(ready)
        }
        thread.name = workerThreadName
        thread.stackSize = 8 * 1024 * 1024
        thread.qualityOfService = .userInitiated
        thread.start()
        ready.wait()
    }()

    internal static var bridgeModuleName: String {
        let full = String(reflecting: MobileUseEvalBridge.self)
        if let dot = full.firstIndex(of: ".") {
            return String(full[..<dot])
        }
        return "MobileUse"
    }

    internal static func register(_ objects: SessionObjects) -> Int {
        lock.lock()
        defer { lock.unlock() }

        nextSessionId = nextSessionId >= Int(Int32.max) - 1 ? 1 : nextSessionId + 1
        let id = nextSessionId
        sessions[id] = WeakObjects(objects)
        if sessions.count >= 32 {
            sessions = sessions.filter { $0.value.value != nil }
        }
        return id
    }

    internal static func unregister(_ id: Int, _ objects: SessionObjects) {
        objects.clear()
        lock.lock()
        if sessions[id]?.value === objects || sessions[id]?.value == nil {
            sessions.removeValue(forKey: id)
        }
        lock.unlock()
    }

    internal static func ensureWorkerStarted() {
        _ = workerStarted
    }

    @inline(never)
    private static func evalWorkerEntryPoint(_ ready: DispatchSemaphore) {
        ready.signal()
        while true {
            Thread.sleep(forTimeInterval: 3600)
        }
    }

    public static func object(at address: UInt) -> AnyObject {
        precondition(address != 0, "Invalid eval target address")
        return Unmanaged<AnyObject>.fromOpaque(UnsafeRawPointer(bitPattern: address)!).takeUnretainedValue()
    }

    public static func evaluate<T>(session: Int, _ body: () throws -> T) -> String {
        evaluateAny(session: session) { try body() }
    }

    @_disfavoredOverload
    public static func evaluate(session: Int, _ body: () throws -> Any?) -> String {
        evaluateAny(session: session, body)
    }

    // LLDB drops actor isolation on async closure literals. A named function retains it.
    public static func evaluate<T>(session _: Int, _ body: () async throws -> T) -> String {
        T.self == Void.self ? "ASYNC_VOID" : "ASYNC_VALUE"
    }

    @_disfavoredOverload
    public static func evaluate(session _: Int, _ body: () async throws -> Any?) -> String {
        "ASYNC_VALUE"
    }

    public static func registerMain<T>(
        session: Int, pinId: String, _ body: @escaping @MainActor () async throws -> T
    ) -> String {
        registerEvaluation(session, pinId) { @MainActor objects in
            try Task.checkCancellation()
            let result = try await body()
            try Task.checkCancellation()
            return EvalEncoder(objects: objects).encodeValue(result)
        }
    }

    public static func registerWorker<T>(
        session: Int, pinId: String, _ body: @escaping @Sendable () async throws -> T
    ) -> String {
        registerEvaluation(session, pinId) { objects in
            try Task.checkCancellation()
            let result = try await body()
            try Task.checkCancellation()
            return EvalEncoder(objects: objects).encodeValue(result)
        }
    }

    private static func registerEvaluation(
        _ session: Int, _ pinId: String, _ evaluation: @escaping SessionObjects.Evaluation
    ) -> String {
        let objects = lock.withLock { sessions[session]?.value }
        guard objects?.register(evaluation, pinId: pinId) == true else { return "STALE" }
        return "ASYNC"
    }

    private static func evaluateAny(session: Int, _ body: () throws -> Any?) -> String {
        do {
            return encodeSuccess(try body(), session: session)
        } catch {
            return encodeFailure(error)
        }
    }

    internal static func encodeSuccess(_ value: Any?, session: Int) -> String {
        let objects = lock.withLock { sessions[session]?.value }
        guard let objects else {
            return encodeFailure(InvalidSessionError(session: session))
        }
        do {
            let bytes = try GeneratedWireCodec.encodeEvalValueBytes(
                EvalEncoder(objects: objects).encodeValue(value),
                capacity: 256
            )
            return storeBuffer(tag: .ok, bytes: bytes)
        } catch {
            return encodeFailure(error)
        }
    }

    internal static func failureMessage(_ error: any Error) -> String {
        let description = String(reflecting: error)
        return description.isEmpty ? "Evaluation failed" : description
    }

    internal static func encodeFailure(_ error: any Error) -> String {
        storeBuffer(tag: .err, bytes: Array(failureMessage(error).utf8))
    }

    private static func storeBuffer(tag: ResultTag, bytes: [UInt8]) -> String {
        lock.lock()
        defer { lock.unlock() }

        let slotIndex = bufferIndex
        bufferIndex = (bufferIndex + 1) % bufferRing.count
        var slot = bufferRing[slotIndex]

        let count = max(bytes.count, 1)
        let maxRetainedIdleCapacity = 65_536
        if slot.ptr == nil || slot.capacity < count || (slot.capacity > maxRetainedIdleCapacity && count <= maxRetainedIdleCapacity) {
            slot.ptr?.deallocate()
            let allocSize = max(count, 256)
            slot.ptr = UnsafeMutableRawPointer.allocate(byteCount: allocSize, alignment: 8)
            slot.capacity = allocSize
            bufferRing[slotIndex] = slot
        }
        let ptr = slot.ptr!
        if !bytes.isEmpty {
            bytes.withUnsafeBytes { raw in
                if let base = raw.baseAddress {
                    ptr.copyMemory(from: base, byteCount: bytes.count)
                }
            }
        }
        return BufferDescriptor(
            tag: tag,
            address: UInt(bitPattern: ptr),
            byteCount: bytes.count
        ).wireValue
    }
}
#endif
