#if DEBUG && (os(macOS) || (os(iOS) && targetEnvironment(simulator)))
import Foundation
#if !MOBILEUSE_SINGLE_MODULE
import MobileUseCore
import MobileUseProtocol
#endif
import Network

// All mutable listener and session state belongs to the same serial Network queue.
public final class SimulatorServer: @unchecked Sendable {
    private let queue = DispatchQueue(label: "io.github.mimichunterz.mobileuse.simulator")
    private let ports: ClosedRange<UInt16>
    private let uiService: (any UiService)?
    private let inputService: (any InputService)?
    private var flutterEvalService: (any FlutterEvalService)?
    private var listener: NWListener?
    private var session: SimulatorSession?
    private var keyboard: SessionKeyboardParams?
    private var foreground = false

    public init(
        ports: ClosedRange<UInt16>,
        uiService: (any UiService)?,
        inputService: (any InputService)? = nil
    ) {
        self.uiService = uiService
        self.inputService = inputService
        self.ports = ports
    }

    deinit {
        let listener = self.listener
        let session = self.session
        queue.async {
            listener?.cancel()
            session?.close()
        }
    }

    public func registerFlutterEvalService(_ service: any FlutterEvalService) {
        queue.async {
            let wasRegistered = self.flutterEvalService != nil
            self.flutterEvalService = service
            // Re-announce updated runtime capabilities if a client connected before plugin registration.
            if !wasRegistered, let session = self.session {
                session.close()
                self.session = nil
            }
        }
    }

    public func start(
        sdk: SdkInfo, app: AppInfo, device: DeviceInfo, screen: ScreenInfo,
        onReady: @Sendable @escaping (UInt16) -> Void
    ) {
        let hasUiService = self.uiService != nil
        let hasInputService = self.inputService != nil
        queue.async {
            if !self.foreground {
                self.foreground = true
                self.session?.updateForeground(true)
            }
            guard self.listener == nil else { return }
            MobileUseEvalBridge.ensureWorkerStarted()
            self.listen(self.ports.lowerBound, hello: { foreground, hasFlutterEvalService in
                let modules = GeneratedDispatcher.descriptors(
                    hasUiService: hasUiService,
                    hasFlutterEvalService: hasFlutterEvalService,
                    hasInputService: hasInputService
                )
                return SessionHelloParams(
                    protocol: ProtocolConstants.protocolVersion,
                    sdk: sdk, app: app, device: device, screen: screen,
                    modules: modules, foreground: foreground
                )
            }, onReady: onReady)
        }
    }

    public func enterBackground() {
        queue.async {
            self.foreground = false
            self.keyboard = nil
            self.session?.updateForeground(false)
        }
    }

    public func updateKeyboard(_ params: SessionKeyboardParams) {
        queue.async {
            self.keyboard = params
            self.session?.updateKeyboard(params)
        }
    }

    public func stop() {
        queue.async {
            self.keyboard = nil
            self.listener?.cancel()
            self.listener = nil
            self.session?.close()
            self.session = nil
        }
    }

    private func listen(
        _ number: UInt16,
        hello: @Sendable @escaping (Bool, Bool) -> SessionHelloParams,
        onReady: @Sendable @escaping (UInt16) -> Void
    ) {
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
                let flutterEvalService = self.flutterEvalService
                let session = SimulatorSession(
                    connection: connection,
                    queue: self.queue,
                    uiService: self.uiService,
                    inputService: self.inputService,
                    flutterEvalService: flutterEvalService
                )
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
                session.start(hello: hello(self.foreground, flutterEvalService != nil))
            }
            listener.start(queue: queue)
        } catch {
            NSLog("MobileUse: cannot create listener: %@", error.localizedDescription)
        }
    }
}
#endif
