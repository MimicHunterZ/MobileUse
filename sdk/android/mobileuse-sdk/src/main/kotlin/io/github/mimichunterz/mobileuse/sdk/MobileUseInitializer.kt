package io.github.mimichunterz.mobileuse.sdk

import android.app.ActivityManager
import android.app.Application
import android.content.Context
import android.content.pm.ApplicationInfo
import android.os.Build
import android.os.Process
import androidx.startup.Initializer
import io.github.mimichunterz.mobileuse.core.MobileUseCore
import io.github.mimichunterz.mobileuse.core.MobileUseModule
import io.github.mimichunterz.mobileuse.core.NodeAdapter
import io.github.mimichunterz.mobileuse.core.NodeProvider
import java.util.ServiceLoader
import org.lsposed.hiddenapibypass.HiddenApiBypass

object MobileUseSdk {
    private fun <T> loadServices(type: Class<T>): List<T> =
        try {
            ServiceLoader.load(type, MobileUseSdk::class.java.classLoader).toList()
        } catch (_: Throwable) {
            emptyList()
        }

    fun init(application: Application) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            runCatching {
                HiddenApiBypass.addHiddenApiExemptions("Landroid/os/SystemProperties;")
            }
        }
        MobileUseCore.start(
            application = application,
            modules = buildList {
                addAll(loadServices(MobileUseModule::class.java))
                if (application.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0) add(EvalModule())
            },
            providers = loadServices(NodeProvider::class.java),
            adapters = loadServices(NodeAdapter::class.java),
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
