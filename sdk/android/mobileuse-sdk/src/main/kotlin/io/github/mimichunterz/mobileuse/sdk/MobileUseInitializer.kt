package io.github.mimichunterz.mobileuse.sdk

import android.app.ActivityManager
import android.app.Application
import android.content.Context
import android.os.Build
import android.os.Process
import androidx.startup.Initializer
import io.github.mimichunterz.mobileuse.core.MobileUseCore
import io.github.mimichunterz.mobileuse.core.NodeAdapter
import io.github.mimichunterz.mobileuse.core.NodeProvider
import java.util.ServiceLoader

public object MobileUseSdk {
    public fun init(application: Application) {
        val discoveredProviders = ArrayList<NodeProvider>()
        val discoveredAdapters = ArrayList<NodeAdapter<*>>()

        try {
            ServiceLoader.load(NodeProvider::class.java).forEach { discoveredProviders.add(it) }
        } catch (_: Throwable) {
        }
        try {
            ServiceLoader.load(NodeAdapter::class.java).forEach { discoveredAdapters.add(it) }
        } catch (_: Throwable) {
        }

        lateinit var viewProvider: ViewProvider
        viewProvider = ViewProvider(
            otherProviders = { discoveredProviders },
            adapters = { discoveredAdapters },
        )
        discoveredProviders.add(viewProvider)

        val uiModule = UiModule(viewProvider)
        MobileUseCore.start(
            application = application,
            modules = listOf(uiModule),
            providers = discoveredProviders,
            adapters = discoveredAdapters,
        )
    }
}

public class MobileUseInitializer : Initializer<Unit> {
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
