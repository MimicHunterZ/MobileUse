#if PERFORMANCE
import SwiftUI

@main
struct PerformanceApp: App {
    var body: some Scene {
        WindowGroup { Workload() }
    }
}

private struct Workload: View {
    @StateObject private var clock = FrameClock()

    var body: some View {
        VStack {
            Text(verbatim: "Frame \(clock.frame)")
            ScrollView {
                LazyVStack {
                    ForEach(0..<(clock.list ? 10_000 : 8), id: \.self) { index in
                        Text(verbatim: "Row \(index) · \(clock.frame)")
                            .frame(height: 40)
                    }
                }
            }
        }
        .onAppear { clock.start() }
    }
}

@MainActor
private final class FrameClock: NSObject, ObservableObject {
    @Published var frame = 0
    let list = CommandLine.arguments.contains("list")
    private var cpu: UInt64 = 0
    private var first: Double = 0

    func start() {
        let link = CADisplayLink(target: self, selector: #selector(tick(_:)))
        link.preferredFramesPerSecond = 60
        link.add(to: .main, forMode: .common)
    }

    @objc private func tick(_ link: CADisplayLink) {
        if frame == 0 {
            first = Date().timeIntervalSince1970
            cpu = clock_gettime_nsec_np(CLOCK_PROCESS_CPUTIME_ID)
        }
        if !list && frame < 180 {
            frame += 1
            return
        }
        link.invalidate()
        let cpuNS = clock_gettime_nsec_np(CLOCK_PROCESS_CPUTIME_ID) - cpu
        let elapsed = Date().timeIntervalSince1970 - first
        var usage = rusage()
        precondition(getrusage(RUSAGE_SELF, &usage) == 0)
        let record = "render \(first) \(frame) \(elapsed) \(cpuNS) \(usage.ru_maxrss)\n"
        FileHandle.standardOutput.write(Data(record.utf8))
    }
}
#endif
