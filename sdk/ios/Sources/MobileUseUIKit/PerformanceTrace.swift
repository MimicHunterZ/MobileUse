#if DEBUG && os(iOS) && MOBILEUSE_PERFORMANCE
import Foundation

@MainActor
final class PerformanceTrace {
    private let started = DispatchTime.now().uptimeNanoseconds

    var windowsNs: UInt64 = 0
    var swiftuiHosts = 0
    var swiftuiDebugNs: UInt64 = 0
    var swiftuiParseNs: UInt64 = 0
    var swiftuiMountsNs: UInt64 = 0
    var swiftuiFreezeNs: UInt64 = 0
    var pagesNs: UInt64 = 0
    var occlusionNs: UInt64 = 0

    func measure<T>(_ bucket: ReferenceWritableKeyPath<PerformanceTrace, UInt64>, _ work: () throws -> T) rethrows -> T {
        let begin = DispatchTime.now().uptimeNanoseconds
        defer {
            self[keyPath: bucket] += DispatchTime.now().uptimeNanoseconds - begin
        }
        return try work()
    }

    func emit(maxLocalId: Int) {
        let totalNs = DispatchTime.now().uptimeNanoseconds - started
        let swiftuiNs = swiftuiDebugNs + swiftuiParseNs + swiftuiMountsNs + swiftuiFreezeNs
        let uikitNs = windowsNs > swiftuiNs ? windowsNs - swiftuiNs : 0
        let lines = """
        capture \(totalNs)
        breakdown total=\(totalNs) uikit=\(uikitNs) swiftuiHosts=\(swiftuiHosts) swiftuiDebug=\(swiftuiDebugNs) swiftuiParse=\(swiftuiParseNs) swiftuiMounts=\(swiftuiMountsNs) swiftuiFreeze=\(swiftuiFreezeNs) pages=\(pagesNs) occlusion=\(occlusionNs) nodes=\(maxLocalId)

        """
        FileHandle.standardOutput.write(Data(lines.utf8))
    }
}
#endif
