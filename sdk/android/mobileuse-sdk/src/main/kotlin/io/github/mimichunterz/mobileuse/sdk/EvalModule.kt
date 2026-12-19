package io.github.mimichunterz.mobileuse.sdk

import android.app.Application
import android.os.Build
import android.util.Base64
import android.view.View
import dalvik.system.InMemoryDexClassLoader
import io.github.mimichunterz.mobileuse.core.MainThread
import io.github.mimichunterz.mobileuse.core.MobileUseContext
import io.github.mimichunterz.mobileuse.core.MobileUseException
import io.github.mimichunterz.mobileuse.core.MobileUseModule
import io.github.mimichunterz.mobileuse.core.NodeHandle
import io.github.mimichunterz.mobileuse.core.NodeRegistry
import io.github.mimichunterz.mobileuse.core.SessionObjects
import io.github.mimichunterz.mobileuse.core.currentNodeRegistry
import io.github.mimichunterz.mobileuse.core.currentRequestCheck
import io.github.mimichunterz.mobileuse.protocol.AndroidEvalParams
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.EvalErrorData
import io.github.mimichunterz.mobileuse.protocol.EvalExecution
import io.github.mimichunterz.mobileuse.protocol.EvalNode
import io.github.mimichunterz.mobileuse.protocol.EvalObject
import io.github.mimichunterz.mobileuse.protocol.EvalTarget
import io.github.mimichunterz.mobileuse.protocol.EvalThread
import io.github.mimichunterz.mobileuse.protocol.EvalUnbound
import io.github.mimichunterz.mobileuse.protocol.EvalValue
import io.github.mimichunterz.mobileuse.protocol.JsonObject
import io.github.mimichunterz.mobileuse.protocol.JsonValue
import io.github.mimichunterz.mobileuse.protocol.ProtocolMethods
import java.io.File
import java.lang.reflect.InvocationTargetException
import java.nio.ByteBuffer
import java.security.DigestInputStream
import java.security.MessageDigest
import kotlin.coroutines.coroutineContext

internal class EvalModule : MobileUseModule {
    override val name = ProtocolMethods.RUNTIME_MODULE
    override val version = 1
    override val methods = listOf(ProtocolMethods.RUNTIME_EVAL_METHOD)
    private lateinit var ctx: MobileUseContext
    private val apkDigest by lazy {
        val digest = MessageDigest.getInstance("SHA-256")
        DigestInputStream(File(ctx.application.applicationInfo.sourceDir).inputStream(), digest).use { stream ->
            val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
            while (stream.read(buffer) != -1) Unit
        }
        digest.digest().joinToString("") { "%02x".format(it) }
    }

    override fun onAttach(context: MobileUseContext) {
        ctx = context
    }

    override suspend fun handle(method: String, params: Map<String, JsonValue>): JsonValue {
        var started = false
        try {
            val query = AndroidEvalParams.fromJson(JsonObject(params))
            val objects = checkNotNull(coroutineContext[SessionObjects])
            val target = query.target
            val checkActive = currentRequestCheck(requireSnapshot = target is EvalNode)
            checkActive()
            val builds = query.apkDigests
            if (builds != null && apkDigest !in builds) {
                throw MobileUseException(ErrorCode.BUILD_MISMATCH, "Install the APK matching the eval build profile")
            }
            checkActive()
            val loader = loadDex(query.dex, ctx.application.classLoader)
            val entry = loader.loadClass("io.github.mimichunterz.mobileuse.eval.SnippetKt")
            check(entry.classLoader === loader) { "Host defines the eval entry point" }
            val execute = entry.getMethod("execute", Application::class.java, Any::class.java)
            val registry = if (target is EvalNode) currentNodeRegistry() else null
            fun bind(): Any? = when (target) {
                EvalUnbound -> null
                is EvalObject -> objects.resolve(target.handle)
                    ?: throw MobileUseException(ErrorCode.STALE_REF, "Object collected or session changed")
                is EvalNode -> resolveNode(target, checkNotNull(registry))
            }
            fun run(self: Any?): JsonValue {
                checkActive()
                started = true
                val result = execute.invoke(null, ctx.application, self)
                checkActive()
                return EvalValue(EvalEncoder(objects).encode(result)).toJson()
            }
            return when (query.thread) {
                EvalThread.MAIN -> MainThread.run { run(bind()) }
                EvalThread.WORKER -> {
                    val self = if (target is EvalNode) MainThread.run { bind() } else bind()
                    run(self)
                }
            }
        } catch (failure: Throwable) {
            val cause = (failure as? InvocationTargetException)?.targetException ?: failure
            val code = if (started) ErrorCode.EVAL_FAILED else (cause as? MobileUseException)?.code ?: ErrorCode.INTERNAL
            val execution = if (started) EvalExecution.FAILED else EvalExecution.NOT_STARTED
            val message = if (cause is MobileUseException && !started) cause.message else cause.toString()
            throw MobileUseException(code, message, EvalErrorData(execution).toJson().entries)
        }
    }

    private fun resolveNode(target: EvalNode, registry: NodeRegistry): Any {
        if (!registry.hasSnapshot || registry.generation != target.generation) stale()
        return when (val node = registry.resolve(target.localId)) {
            null -> stale()
            is View -> node.takeIf { it.isAttachedToWindow } ?: stale()
            is NodeHandle -> {
                if (!node.isAlive()) stale()
                node.evalTarget ?: throw MobileUseException(ErrorCode.UNSUPPORTED, "No Android instance for this virtual node")
            }
            else -> node.takeIf { PageCollector.isLivePage(it, ctx.foregroundTracker, registry) } ?: stale()
        }
    }

    private fun stale(): Nothing = throw MobileUseException(ErrorCode.STALE_REF, "Snapshot or node expired")

    private fun loadDex(dex: List<String>, parent: ClassLoader): ClassLoader {
        val buffers = dex.map { ByteBuffer.wrap(Base64.decode(it, Base64.NO_WRAP)) }
        if (buffers.size == 1) return InMemoryDexClassLoader(buffers.single(), parent)
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O_MR1) {
            throw MobileUseException(ErrorCode.UNSUPPORTED, "Multiple DEX buffers require API 27")
        }
        return InMemoryDexClassLoader(buffers.toTypedArray(), parent)
    }
}
