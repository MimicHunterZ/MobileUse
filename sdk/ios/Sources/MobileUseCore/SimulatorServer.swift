#if DEBUG && (os(macOS) || (os(iOS) && targetEnvironment(simulator)))
import Foundation
#if !MOBILEUSE_SINGLE_MODULE
import MobileUseProtocol
#endif
import Network

// All mutable listener and session state belongs to the same serial Network queue.
package final class SimulatorServer: @unchecked Sendable {
    private let queue = DispatchQueue(label: "io.github.mimichunterz.mobileuse.simulator")
    private let ports: ClosedRange<UInt16>
    private let getTree: GetTree?
    private var listener: NWListener?
    private var session: SimulatorSession?
    private var keyboard: SessionKeyboardParams?
    private var foreground = false

    package init(ports: ClosedRange<UInt16>, getTree: GetTree?) {
        self.getTree = getTree
        self.ports = ports
    }

    package func start(
        sdk: SdkInfo, app: AppInfo, device: DeviceInfo, screen: ScreenInfo,
        onReady: @Sendable @escaping (UInt16) -> Void
    ) {
        let runtime = ModuleDescriptor(
            name: ProtocolMethods.runtimeModule,
            version: 1,
            methods: [ProtocolMethods.runtimeResolveMethod, ProtocolMethods.runtimeReleaseMethod]
        )
        let modules = getTree == nil ? [runtime] : [
            ModuleDescriptor(
                name: ProtocolMethods.uiModule,
                version: 1,
                methods: [ProtocolMethods.uiGetTreeMethod, ProtocolMethods.uiLocateMethod]
            ),
            runtime,
        ]
        queue.async {
            if !self.foreground {
                self.foreground = true
                self.session?.updateForeground(true)
            }
            guard self.listener == nil else { return }
            MobileUseEvalBridge.ensureWorkerStarted()
            self.listen(self.ports.lowerBound, hello: { foreground in
                SessionHelloParams(
                    protocol: ProtocolConstants.protocolVersion,
                    sdk: sdk, app: app, device: device, screen: screen,
                    modules: modules, foreground: foreground
                )
            }, onReady: onReady)
        }
    }

    package func enterBackground() {
        queue.async {
            self.foreground = false
            self.keyboard = nil
            self.session?.updateForeground(false)
        }
    }

    package func updateKeyboard(_ params: SessionKeyboardParams) {
        queue.async {
            self.keyboard = params
            self.session?.updateKeyboard(params)
        }
    }

    package func stop() {
        queue.async {
            self.keyboard = nil
            self.listener?.cancel()
            self.listener = nil
            self.session?.close()
            self.session = nil
        }
    }

    private func listen(_ number: UInt16, hello: @Sendable @escaping (Bool) -> SessionHelloParams, onReady: @Sendable @escaping (UInt16) -> Void) {
        let parameters = NWParameters.tcp
        guard let port = NWEndpoint.Port(rawValue: number) else { return }
        parameters.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: port)
        do {
            let listener = try NWListener(using: parameters)
            self.listener = listener
            listener.stateUpdateHandler = { [weak self, weak listener] state in
                guard let self, let listener, self.listener === listener else { return }
                switch state {
                case .ready:
                    if let bound = listener.port { onReady(bound.rawValue) }
                case .failed(let error), .waiting(let error):
                    listener.cancel()
                    self.listener = nil
                    if error == .posix(.EADDRINUSE), number < self.ports.upperBound {
                        self.listen(number + 1, hello: hello, onReady: onReady)
                    } else {
                        NSLog("MobileUse: cannot listen on 127.0.0.1:%d: %@", number, error.localizedDescription)
                    }
                default:
                    break
                }
            }
            listener.newConnectionHandler = { [weak self, weak listener] connection in
                guard let self, let listener, self.listener === listener else {
                    connection.cancel()
                    return
                }
                self.session?.close()
                let session = SimulatorSession(connection: connection, queue: self.queue, getTree: self.getTree)
                self.session = session
                connection.stateUpdateHandler = { [weak self, weak connection] state in
                    guard let self, let connection, self.session?.connection === connection else { return }
                    switch state {
                    case .cancelled, .failed, .waiting:
                        self.session?.close()
                        self.session = nil
                    default:
                        break
                    }
                }
                if let keyboard = self.keyboard { session.updateKeyboard(keyboard) }
                session.start(hello: hello(self.foreground))
            }
            listener.start(queue: queue)
        } catch {
            NSLog("MobileUse: cannot create listener: %@", error.localizedDescription)
        }
    }
}
#endif
