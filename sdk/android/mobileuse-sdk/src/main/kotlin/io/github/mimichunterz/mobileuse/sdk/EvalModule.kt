package io.github.mimichunterz.mobileuse.sdk

import android.app.Application
import android.os.Build
import android.util.Base64
import dalvik.system.InMemoryDexClassLoader
import io.github.mimichunterz.mobileuse.core.MainThread
import io.github.mimichunterz.mobileuse.core.MobileUseContext
import io.github.mimichunterz.mobileuse.core.MobileUseException
import io.github.mimichunterz.mobileuse.core.MobileUseModule
import io.github.mimichunterz.mobileuse.core.NodeHandle
import io.github.mimichunterz.mobileuse.core.SessionObjects
import io.github.mimichunterz.mobileuse.core.currentRequestCheck
import io.github.mimichunterz.mobileuse.protocol.AndroidEvalParams
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.EvalErrorData
import io.github.mimichunterz.mobileuse.protocol.EvalExecution
import io.github.mimichunterz.mobileuse.protocol.EvalNode
import io.github.mimichunterz.mobileuse.protocol.EvalObject
import io.github.mimichunterz.mobileuse.protocol.EvalThread
import io.github.mimichunterz.mobileuse.protocol.EvalUnbound
import io.github.mimichunterz.mobileuse.protocol.EvalValue
import io.github.mimichunterz.mobileuse.protocol.JsonObject
import io.github.mimichunterz.mobileuse.protocol.JsonValue
import io.github.mimichunterz.mobileuse.protocol.ProtocolDecodeException
import io.github.mimichunterz.mobileuse.protocol.ProtocolMethods
import java.lang.reflect.InvocationTargetException
import java.nio.ByteBuffer
import kotlin.coroutines.coroutineContext

internal class EvalModule : MobileUseModule {
    override val name = ProtocolMethods.RUNTIME_MODULE
    override val version = 1
    override val methods = listOf(ProtocolMethods.RUNTIME_EVAL_METHOD)
    private lateinit var ctx: MobileUseContext
    private lateinit var capture: UiCapture

    override fun onAttach(context: MobileUseContext) {
        ctx = context
        capture = UiCapture(context)
    }

    override suspend fun handle(method: String, params: Map<String, JsonValue>): JsonValue {
        var started = false
        try {
            val query = try {
                AndroidEvalParams.fromJson(JsonObject(params))
            } catch (_: ProtocolDecodeException) {
                throw MobileUseException(ErrorCode.INVALID_ARGS, "Invalid eval request")
            }
            val objects = checkNotNull(coroutineContext[SessionObjects])
            val target = query.target
            if (target is EvalNode &&
                (target.localId <= 0 || (params["target"] as? JsonObject)?.entries?.keys != target.toJson().entries.keys)
            ) {
                throw MobileUseException(ErrorCode.INVALID_ARGS, "Invalid eval node")
            }
            val checkActive = currentRequestCheck()
            checkActive()
            val loader = loadDex(query.dex, ctx.application.classLoader)
            val entry = loader.loadClass("io.github.mimichunterz.mobileuse.eval.SnippetKt")
            check(entry.classLoader === loader) { "Host defines the eval entry point" }
            val execute = entry.getMethod("execute", Application::class.java, Any::class.java)
            fun instance(node: Any): Any {
                if (node !is NodeHandle) return node
                return node.evalTarget ?: throw MobileUseException(ErrorCode.UNSUPPORTED, "No Android instance for this virtual node")
            }
            fun run(self: Any?): JsonValue {
                checkActive()
                started = true
                val result = execute.invoke(null, ctx.application, self)
                checkActive()
                return EvalValue(EvalEncoder(objects, checkActive).encode(result)).toJson()
            }
            val self = when (target) {
                EvalUnbound -> null
                is EvalObject -> objects.resolve(target.handle)
                    ?: throw MobileUseException(ErrorCode.STALE_REF, "Object collected or session changed")
                is EvalNode -> return when (query.thread) {
                    EvalThread.MAIN -> capture.withTarget(target.localId, forEval = true) { run(instance(it)) }
                    EvalThread.WORKER -> run(capture.withTarget(target.localId, forEval = true, operation = ::instance))
                }
            }
            return when (query.thread) {
                EvalThread.MAIN -> MainThread.run { run(self) }
                EvalThread.WORKER -> run(self)
            }
        } catch (failure: Throwable) {
            val cause = (failure as? InvocationTargetException)?.targetException ?: failure
            val code = if (started) ErrorCode.EVAL_FAILED else (cause as? MobileUseException)?.code ?: ErrorCode.INTERNAL
            val execution = if (started) EvalExecution.FAILED else EvalExecution.NOT_STARTED
            val message = if (cause is MobileUseException && !started) cause.message else cause.toString()
            throw MobileUseException(code, message, EvalErrorData(execution).toJson().entries)
        }
    }

    private fun loadDex(dex: List<String>, parent: ClassLoader): ClassLoader {
        val buffers = dex.map { ByteBuffer.wrap(Base64.decode(it, Base64.NO_WRAP)) }
        if (buffers.size == 1) return InMemoryDexClassLoader(buffers.single(), parent)
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O_MR1) {
            throw MobileUseException(ErrorCode.UNSUPPORTED, "Multiple DEX buffers require API 27")
        }
        return InMemoryDexClassLoader(buffers.toTypedArray(), parent)
    }
}
