package io.github.mimichunterz.mobileuse.core

import android.app.Application
import android.content.pm.PackageManager
import android.os.Build
import android.os.Process
import io.github.mimichunterz.mobileuse.protocol.AppInfo
import io.github.mimichunterz.mobileuse.protocol.DeviceInfo
import io.github.mimichunterz.mobileuse.protocol.Platform
import io.github.mimichunterz.mobileuse.protocol.ProtocolConstants
import io.github.mimichunterz.mobileuse.protocol.SdkInfo
import io.github.mimichunterz.mobileuse.protocol.SessionHelloParams
import java.util.concurrent.atomic.AtomicBoolean

object MobileUseCore {
    const val SDK_VERSION: String = "0.1.0"
    const val PROTOCOL_VERSION: Int = ProtocolConstants.PROTOCOL_VERSION

    private val started = AtomicBoolean(false)
    private var transport: LocalSocketTransport? = null
    private var router: RpcRouter? = null
    private var tracker: ForegroundTracker? = null
    private var appRef: Application? = null

    fun start(
        application: Application,
        modules: List<MobileUseModule>,
        providers: List<NodeProvider> = emptyList(),
        adapters: List<NodeAdapter<*>> = emptyList(),
    ) {
        if (!started.compareAndSet(false, true)) return

        val foregroundTracker = ForegroundTracker()
        application.registerActivityLifecycleCallbacks(foregroundTracker)

        val registry = NodeRegistry()
        val ctx = MobileUseContext(
            application = application,
            registry = registry,
            foregroundTracker = foregroundTracker,
            providers = providers.sortedByDescending { it.priority },
            adapters = adapters,
        )

        val rpcRouter = RpcRouter()
        for (module in modules) {
            rpcRouter.register(module, ctx)
        }

        val socketTransport = LocalSocketTransport(rpcRouter, foregroundTracker.foreground) { foreground ->
            buildHello(application, rpcRouter, foreground)
        }
        socketTransport.start()

        appRef = application
        tracker = foregroundTracker
        router = rpcRouter
        transport = socketTransport
    }

    fun stop() {
        if (!started.compareAndSet(true, false)) return
        transport?.stop()
        transport = null
        router?.detachAll()
        router = null
        val t = tracker
        val app = appRef
        if (t != null && app != null) {
            app.unregisterActivityLifecycleCallbacks(t)
        }
        tracker = null
        appRef = null
    }

    private fun buildHello(application: Application, router: RpcRouter, foreground: Boolean): SessionHelloParams {
        val pm = application.packageManager
        val pkgName = application.packageName
        val appLabel = try {
            pm.getApplicationLabel(application.applicationInfo).toString()
        } catch (_: Throwable) {
            pkgName
        }
        val appVersion = try {
            val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.getPackageInfo(pkgName, PackageManager.PackageInfoFlags.of(0))
            } else {
                @Suppress("DEPRECATION")
                pm.getPackageInfo(pkgName, 0)
            }
            info.versionName ?: "0.0.0"
        } catch (_: Throwable) {
            "0.0.0"
        }

        return SessionHelloParams(
            protocol = ProtocolConstants.PROTOCOL_VERSION,
            sdk = SdkInfo(version = SDK_VERSION, platform = Platform.ANDROID),
            app = AppInfo(
                id = pkgName,
                name = appLabel,
                version = appVersion,
                pid = Process.myPid(),
            ),
            device = DeviceInfo(
                osVersion = Build.VERSION.RELEASE ?: Build.VERSION.SDK_INT.toString(),
                model = Build.MODEL ?: "Android",
                simulatorUdid = null,
            ),
            screen = ScreenHelper.currentScreen(application),
            modules = router.descriptors(),
            foreground = foreground,
        )
    }
}
