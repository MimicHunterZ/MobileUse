package io.github.mimichunterz.mobileuse.sdk

import android.app.ActivityManager
import android.app.Application
import android.content.Context
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.os.Build
import android.os.Process
import androidx.startup.Initializer
import io.github.mimichunterz.mobileuse.core.FlutterEvalService
import io.github.mimichunterz.mobileuse.core.ForegroundTracker
import io.github.mimichunterz.mobileuse.core.MobileUseContext
import io.github.mimichunterz.mobileuse.core.NodeAdapter
import io.github.mimichunterz.mobileuse.core.NodeProvider
import io.github.mimichunterz.mobileuse.core.ScreenHelper
import io.github.mimichunterz.mobileuse.protocol.AppInfo
import io.github.mimichunterz.mobileuse.protocol.DeviceInfo
import io.github.mimichunterz.mobileuse.protocol.ModuleDescriptor
import io.github.mimichunterz.mobileuse.protocol.Platform
import io.github.mimichunterz.mobileuse.protocol.ProtocolConstants
import io.github.mimichunterz.mobileuse.protocol.SdkInfo
import io.github.mimichunterz.mobileuse.protocol.SessionHelloParams
import io.github.mimichunterz.mobileuse.transport.MobileUseTransport
import io.github.mimichunterz.mobileuse.transport.TransportHandle
import java.util.ServiceLoader
import java.util.concurrent.atomic.AtomicBoolean
import org.lsposed.hiddenapibypass.HiddenApiBypass

object MobileUseSdk {
    const val SDK_VERSION: String = "0.1.0"
    const val PROTOCOL_VERSION: Int = ProtocolConstants.PROTOCOL_VERSION

    private val started = AtomicBoolean(false)
    private var handle: TransportHandle? = null
    private var tracker: ForegroundTracker? = null
    private var appRef: Application? = null

    private fun <T> loadServices(type: Class<T>): List<T> =
        try {
            ServiceLoader.load(type, MobileUseSdk::class.java.classLoader).toList()
        } catch (_: Throwable) {
            emptyList()
        }

    fun init(application: Application) {
        if (!started.compareAndSet(false, true)) return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            runCatching {
                HiddenApiBypass.addHiddenApiExemptions("Landroid/os/SystemProperties;")
            }
        }
        val foregroundTracker = ForegroundTracker()
        application.registerActivityLifecycleCallbacks(foregroundTracker)

        val ctx = MobileUseContext(
            application = application,
            foregroundTracker = foregroundTracker,
            providers = loadServices(NodeProvider::class.java).sortedByDescending { it.priority },
            adapters = loadServices(NodeAdapter::class.java),
        )
        val capture = UiCapture(ctx)
        val uiService = UiModule(capture)
        val debuggable = application.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0
        if (debuggable) EvalModule.clearCache(application)
        val evalService = if (debuggable) EvalModule(ctx, capture) else null
        val flutterEvalService = if (debuggable) {
            loadServices(FlutterEvalService::class.java).firstOrNull()
        } else null

        val transportHandle = MobileUseTransport.start(
            foregroundTracker = foregroundTracker,
            helloSupplier = { modules, foreground ->
                buildHello(application, modules, foreground)
            },
            uiService = uiService,
            evalService = evalService,
            flutterEvalService = flutterEvalService,
        )

        appRef = application
        tracker = foregroundTracker
        handle = transportHandle
    }

    fun stop() {
        if (!started.compareAndSet(true, false)) return
        handle?.stop()
        handle = null
        val t = tracker
        val app = appRef
        if (t != null && app != null) {
            app.unregisterActivityLifecycleCallbacks(t)
        }
        if (app != null && app.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0) {
            EvalModule.clearCache(app)
        }
        tracker = null
        appRef = null
    }

    internal fun buildHello(
        application: Application,
        modules: List<ModuleDescriptor>,
        foreground: Boolean,
    ): SessionHelloParams {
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
            modules = modules,
            foreground = foreground,
        )
    }
}

class MobileUseInitializer : Initializer<Unit> {
    override fun create(context: Context) {
        val app = context.applicationContext as? Application ?: return
        if (!isMainProcess(app)) return
        MobileUseSdk.init(app)
    }

    override fun dependencies(): List<Class<out Initializer<*>>> = emptyList()

    private fun isMainProcess(app: Application): Boolean {
        val current = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            Application.getProcessName()
        } else {
            val pid = Process.myPid()
            val am = app.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
            am?.runningAppProcesses?.firstOrNull { it.pid == pid }?.processName
        }
        return current == null || current == app.packageName
    }
}
