#if CONSOLE
import Foundation
import OSLog

func logConsoleStartup() {
    let token = "Console-\(ProcessInfo.processInfo.processIdentifier)"
    print("\(token) Swift 输出")
    debugPrint("\(token) debugPrint")
    FileHandle.standardError.write(Data("\(token) stderr\n".utf8))
    let logger = Logger(subsystem: "org.example.console", category: "Launch")
    logger.debug("\(token, privacy: .public) Debug")
    logger.notice("\(token, privacy: .public) Ready")
}
#endif
