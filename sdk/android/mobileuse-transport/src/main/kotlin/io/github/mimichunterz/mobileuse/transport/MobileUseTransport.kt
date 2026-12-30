package io.github.mimichunterz.mobileuse.transport

import io.github.mimichunterz.mobileuse.core.EvalService
import io.github.mimichunterz.mobileuse.core.FlutterEvalService
import io.github.mimichunterz.mobileuse.core.ForegroundTracker
import io.github.mimichunterz.mobileuse.core.InputService
import io.github.mimichunterz.mobileuse.core.PerformanceConfig
import io.github.mimichunterz.mobileuse.core.UiService
import io.github.mimichunterz.mobileuse.protocol.ModuleDescriptor
import io.github.mimichunterz.mobileuse.protocol.SessionHelloParams

interface TransportHandle {
    fun stop()
}

object MobileUseTransport {
    fun start(
        foregroundTracker: ForegroundTracker,
        helloSupplier: (modules: List<ModuleDescriptor>, foreground: Boolean) -> SessionHelloParams,
        uiService: UiService,
        evalService: EvalService? = null,
        flutterEvalService: FlutterEvalService? = null,
    ): TransportHandle = start(foregroundTracker, helloSupplier, uiService, evalService, flutterEvalService, null)

    fun start(
        foregroundTracker: ForegroundTracker,
        helloSupplier: (modules: List<ModuleDescriptor>, foreground: Boolean) -> SessionHelloParams,
        uiService: UiService,
        evalService: EvalService?,
        flutterEvalService: FlutterEvalService?,
        inputService: InputService?,
    ): TransportHandle {
        val router = RpcRouter(uiService, evalService, flutterEvalService, inputService)
        val modules = router.descriptors()
        val transport = LocalSocketTransport(
            router = router,
            foreground = foregroundTracker.foreground,
            performanceEnabled = PerformanceConfig::isEnabled,
        ) { isForeground ->
            helloSupplier(modules, isForeground)
        }
        transport.start()
        return object : TransportHandle {
            override fun stop() {
                transport.stop()
                router.close()
            }
        }
    }
}
