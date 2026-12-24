#if DEBUG && (!os(iOS) || targetEnvironment(simulator)) && MOBILEUSE_PERFORMANCE
package enum PerformanceContext {
    @TaskLocal package static var requestId: String?
    @TaskLocal package static var mainDispatchedAt: UInt64?
}
#endif
