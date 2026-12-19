package io.github.mimichunterz.mobileuse.core

import android.app.Application
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.JsonCodec
import io.github.mimichunterz.mobileuse.protocol.JsonObject
import io.github.mimichunterz.mobileuse.protocol.JsonValue
import io.github.mimichunterz.mobileuse.protocol.ModuleDescriptor
import io.github.mimichunterz.mobileuse.protocol.ProtocolConstants
import io.github.mimichunterz.mobileuse.protocol.ProtocolDecodeException
import io.github.mimichunterz.mobileuse.protocol.ProtocolMethods
import io.github.mimichunterz.mobileuse.protocol.RpcError
import io.github.mimichunterz.mobileuse.protocol.RpcErrorResponse
import io.github.mimichunterz.mobileuse.protocol.RpcRequest
import io.github.mimichunterz.mobileuse.protocol.RpcResponse
import io.github.mimichunterz.mobileuse.protocol.RpcSuccessResponse
import io.github.mimichunterz.mobileuse.protocol.UiGetTreeParams
import java.nio.charset.StandardCharsets
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicReference
import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext
import kotlin.coroutines.EmptyCoroutineContext
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.cancel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout

/**
 * @param providers NodeProviders for UI frameworks embedded in the View tree, highest priority first.
 * @param adapters NodeAdapters describing specific component types through their public API.
 */
class MobileUseContext(
    val application: Application,
    val foregroundTracker: ForegroundTracker,
    val providers: List<NodeProvider>,
    val adapters: List<NodeAdapter<*>>,
)

internal class SessionNodes(val params: UiGetTreeParams) : AbstractCoroutineContextElement(Key) {
    companion object Key : CoroutineContext.Key<SessionNodes>

    @Volatile
    var registry: NodeRegistry? = NodeRegistry()
        private set

    @Volatile
    var published = false
        private set

    fun invalidate() {
        registry = null
    }

    fun finish(bytes: Int) {
        if (bytes <= ProtocolConstants.MAX_FRAME_BYTES) published = registry != null else invalidate()
    }
}

suspend fun currentNodeRegistry(): NodeRegistry =
    currentCoroutineContext()[SessionNodes]?.registry
        ?: throw MobileUseException(ErrorCode.STALE_REF, "Snapshot expired; run tree again")

suspend fun currentRequestCheck(requireSnapshot: Boolean): () -> Unit {
    val context = currentCoroutineContext()
    val snapshot = context[SessionNodes]
    return {
        context.ensureActive()
        if (requireSnapshot && snapshot?.registry == null) throw MobileUseException(ErrorCode.STALE_REF, "Snapshot expired; run tree again")
    }
}

suspend fun currentTreeParams(): UiGetTreeParams =
    currentCoroutineContext()[SessionNodes]?.params
        ?: throw MobileUseException(ErrorCode.INVALID_ARGS, "Invalid tree request")

internal class RpcSession(
    private val router: RpcRouter,
) {
    private val nodes = AtomicReference<SessionNodes?>()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default + SessionObjects())
    private val inFlight = ConcurrentHashMap<String, Job>()

    private fun beginCapture(request: RpcRequest, perfCtx: PerformanceContext?): SessionNodes? {
        if (request.timeoutMs?.let { it <= 0 } == true) return null
        val params = request.params.orEmpty()
        val start = perfCtx?.let { System.nanoTime() }
        val options = try {
            UiGetTreeParams.fromJson(JsonObject(params))
        } catch (_: ProtocolDecodeException) {
            return null
        } finally {
            if (perfCtx != null && start != null) perfCtx.addDecodeNs(System.nanoTime() - start)
        }
        if (params.keys != options.toJson().entries.keys) return null
        val capture = SessionNodes(options)
        nodes.getAndSet(capture)?.invalidate()
        return capture
    }

    fun launch(
        request: RpcRequest,
        onResponse: (ByteArray) -> Unit,
    ): Job = launch(request, null, onResponse)

    fun launch(
        request: RpcRequest,
        perfCtx: PerformanceContext?,
        onResponse: (ByteArray) -> Unit,
    ): Job {
        // Reserve the generation on the reader thread, even if cancellation wins before dispatch.
        val capture = if (request.method == ProtocolMethods.UI_GET_TREE) beginCapture(request, perfCtx) else null
        val snapshot = when (request.method) {
            ProtocolMethods.UI_LOCATE, ProtocolMethods.RUNTIME_EVAL -> nodes.get()?.takeIf { it.published }
            else -> capture
        }
        val context = (perfCtx ?: EmptyCoroutineContext) + (snapshot ?: EmptyCoroutineContext)
        val job = scope.launch(context = context, start = CoroutineStart.LAZY) {
            val responseBytes = router.dispatchEncoded(request) { capture?.invalidate() }
            ensureActive()
            capture?.finish(responseBytes.size)
            onResponse(responseBytes)
        }
        // Register synchronously on the reader thread so a following RpcCancel cannot race ahead of launch.
        inFlight[request.id] = job
        job.invokeOnCompletion { cause ->
            if (cause != null) capture?.invalidate()
            inFlight.remove(request.id, job)
            if (cause is CancellationException) {
                perfCtx?.emitRpc(PerfRpcStatus.CANCELLED, 0L)
            } else if (cause != null) {
                perfCtx?.emitRpc(PerfRpcStatus.ERROR, 0L)
            }
        }
        job.start()
        return job
    }

    fun observeForeground(state: StateFlow<Boolean>, notify: (Boolean) -> Unit) {
        scope.launch(Dispatchers.IO) { state.collect { notify(it) } }
    }

    fun cancel(requestId: String) {
        inFlight.remove(requestId)?.cancel(CancellationException("Request cancelled"))
    }

    fun close() {
        scope.cancel()
        nodes.getAndSet(null)?.invalidate()
        inFlight.clear()
    }
}

class RpcRouter {
    private val modules = LinkedHashMap<String, MobileUseModule>()

    fun register(module: MobileUseModule, context: MobileUseContext) {
        modules[module.name] = module
        module.onAttach(context)
    }

    fun descriptors(): List<ModuleDescriptor> =
        modules.values.map { ModuleDescriptor(it.name, it.version, it.methods) }

    suspend fun dispatch(request: RpcRequest): RpcResponse =
        execute(
            request = request,
            onError = { it },
        ) { module, methodName, params ->
            RpcSuccessResponse(id = request.id, result = module.handle(methodName, params))
        }

    suspend fun dispatchEncoded(request: RpcRequest, onFailure: () -> Unit): ByteArray =
        execute(
            request = request,
            onError = {
                onFailure()
                encodeResponse(it)
            },
        ) { module, methodName, params ->
            module.handleStream(request.id, methodName, params)
                ?: encodeResponse(
                    RpcSuccessResponse(id = request.id, result = module.handle(methodName, params)),
                )
        }

    private suspend fun <T> execute(
        request: RpcRequest,
        onError: (RpcErrorResponse) -> T,
        invoke: suspend (MobileUseModule, String, Map<String, JsonValue>) -> T,
    ): T {
        val perfCtx = currentPerformanceContext()
        fun reject(code: ErrorCode, message: String): T {
            perfCtx?.markStatus(PerfRpcStatus.ERROR)
            return onError(RpcErrorResponse(id = request.id, error = RpcError(code = code, message = message)))
        }

        val dot = request.method.indexOf('.')
        if (dot <= 0 || dot == request.method.lastIndex) {
            return reject(ErrorCode.UNSUPPORTED, "Invalid method name '${request.method}': expected <module>.<method>")
        }

        val moduleName = request.method.substring(0, dot)
        val methodName = request.method.substring(dot + 1)
        val module = modules[moduleName]
            ?: return reject(ErrorCode.UNSUPPORTED, "Module '$moduleName' is not registered")

        if (methodName !in module.methods) {
            return reject(ErrorCode.UNSUPPORTED, "Method '${request.method}' is not declared by module '$moduleName'")
        }

        val timeoutMs = request.timeoutMs?.toLong() ?: DEFAULT_TIMEOUT_MS
        if (timeoutMs <= 0L) {
            return reject(ErrorCode.INVALID_ARGS, "Invalid timeoutMs: $timeoutMs")
        }

        return try {
            withTimeout(timeoutMs) {
                invoke(module, methodName, request.params ?: emptyMap())
            }
        } catch (t: Throwable) {
            if (!currentCoroutineContext().isActive) {
                throw (t as? CancellationException) ?: CancellationException(t.message, t)
            }
            val error = mapError(t)
            perfCtx?.markStatus(if (error.code == ErrorCode.TIMEOUT) PerfRpcStatus.TIMEOUT else PerfRpcStatus.ERROR)
            onError(RpcErrorResponse(id = request.id, error = error))
        }
    }

    private fun mapError(t: Throwable): RpcError = when (t) {
        is MobileUseException -> RpcError(code = t.code, message = t.message, data = t.data)
        is TimeoutCancellationException -> RpcError(code = ErrorCode.TIMEOUT, message = "Request timed out")
        is CancellationException -> RpcError(code = ErrorCode.TIMEOUT, message = "Request cancelled")
        else -> RpcError(code = ErrorCode.INTERNAL, message = t.message ?: t::class.java.simpleName)
    }

    private fun encodeResponse(response: RpcResponse): ByteArray =
        JsonCodec.stringify(response.toJson()).toByteArray(StandardCharsets.UTF_8)

    fun detachAll() {
        for (module in modules.values) {
            module.onDetach()
        }
        modules.clear()
    }

    companion object {
        const val DEFAULT_TIMEOUT_MS: Long = 10_000L
    }
}
