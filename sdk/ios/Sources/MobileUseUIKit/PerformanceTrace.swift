#if DEBUG && os(iOS) && targetEnvironment(simulator) && MOBILEUSE_PERFORMANCE
import Foundation
#if !MOBILEUSE_SINGLE_MODULE
import MobileUseCore
#endif

@MainActor
final class PerformanceTrace {
    enum Owner: Equatable {
        case uikit
        case provider(String)
    }

    private let started: UInt64
    private let requestId: String
    private let mainWaitNs: UInt64

    private var activeOwner: Owner?
    private var activeSince: UInt64 = 0

    var uikitNs: UInt64 = 0
    var providerNs: [String: UInt64] = [:]
    var swiftuiHosts = 0
    var swiftuiRecords = 0
    var swiftuiMountCount = 0
    var swiftuiDebugNs: UInt64 = 0
    var swiftuiParseNs: UInt64 = 0
    var swiftuiMountsNs: UInt64 = 0
    var swiftuiFreezeNs: UInt64 = 0
    var pagesNs: UInt64 = 0
    var occlusionNs: UInt64 = 0

    init() {
        let now = DispatchTime.now().uptimeNanoseconds
        started = now
        requestId = PerformanceContext.requestId ?? "-"
        mainWaitNs = PerformanceContext.mainDispatchedAt.map { now > $0 ? now - $0 : 0 } ?? 0
    }

    func measure<T>(_ bucket: ReferenceWritableKeyPath<PerformanceTrace, UInt64>, _ work: () throws -> T) rethrows -> T {
        let begin = DispatchTime.now().uptimeNanoseconds
        defer {
            self[keyPath: bucket] += elapsed(since: begin, until: DispatchTime.now().uptimeNanoseconds)
        }
        return try work()
    }

    func withOwner<T>(_ owner: Owner, _ work: () throws -> T) rethrows -> T {
        if activeOwner == owner {
            return try work()
        }
        let now = DispatchTime.now().uptimeNanoseconds
        let previous = activeOwner
        if let previous {
            credit(previous, elapsed(since: activeSince, until: now))
        }
        activeOwner = owner
        activeSince = now
        defer {
            let end = DispatchTime.now().uptimeNanoseconds
            credit(owner, elapsed(since: activeSince, until: end))
            activeOwner = previous
            activeSince = end
        }
        return try work()
    }

    func emit(nodeCount: Int) {
        let totalNs = elapsed(since: started, until: DispatchTime.now().uptimeNanoseconds)
        let providerFields = providerNs.keys.sorted().map { " provider.\($0)=\(providerNs[$0] ?? 0)" }.joined()
        let lines = """
        capture id=\(requestId) total=\(totalNs) mainWait=\(mainWaitNs)
        breakdown id=\(requestId) total=\(totalNs) uikit=\(uikitNs)\(providerFields) swiftuiHosts=\(swiftuiHosts) swiftuiRecords=\(swiftuiRecords) swiftuiMountCount=\(swiftuiMountCount) swiftuiDebug=\(swiftuiDebugNs) swiftuiParse=\(swiftuiParseNs) swiftuiMounts=\(swiftuiMountsNs) swiftuiFreeze=\(swiftuiFreezeNs) pages=\(pagesNs) occlusion=\(occlusionNs) nodes=\(nodeCount)

        """
        FileHandle.standardOutput.write(Data(lines.utf8))
    }

    private func credit(_ owner: Owner, _ duration: UInt64) {
        switch owner {
        case .uikit:
            uikitNs += duration
        case .provider(let id):
            providerNs[id, default: 0] += duration
        }
    }

    private func elapsed(since start: UInt64, until end: UInt64) -> UInt64 {
        end > start ? end - start : 0
    }
}
#endif
