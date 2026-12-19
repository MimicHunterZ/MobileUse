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
import kotlinx.coroutines.withContext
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

internal class SessionNodes(
    val params: UiGetTreeParams?,
    previous: NodeBindings,
    private val session: SessionState,
) : AbstractCoroutineContextElement(Key) {
    companion object Key : CoroutineContext.Key<SessionNodes>

    val registry by lazy { NodeRegistry(previous) }
    val active: Boolean get() = params == null || session.pending === this

    fun invalidate() = session.discard(this)

    suspend fun publish() {
        val bindings = registry.bindings()
        currentCoroutineContext().ensureActive()
        session.publish(this, bindings)
    }
}

suspend fun currentRequestCheck(): () -> Unit = currentCoroutineContext()::ensureActive

suspend fun currentNodeRegistry(): NodeRegistry =
    currentCoroutineContext()[SessionNodes]?.registry
        ?: throw MobileUseException(ErrorCode.STALE_REF, "Node session expired")

suspend fun currentTreeCapture(): Pair<UiGetTreeParams, NodeRegistry> {
    val capture = currentCoroutineContext()[SessionNodes]
    val params = capture?.params ?: throw MobileUseException(ErrorCode.INVALID_ARGS, "Invalid tree request")
    if (!capture.active) throw MobileUseException(ErrorCode.TIMEOUT, "Capture superseded")
    return params to capture.registry
}

internal class SessionState {
    private var bindings = NodeBindings(emptyMap(), 0)
    private var objects = SessionObjects()

    @Volatile
    var pending: SessionNodes? = null
        private set

    @Synchronized
    fun prepare(request: RpcRequest, perfCtx: PerformanceContext?): CoroutineContext = when (request.method) {
        ProtocolMethods.UI_GET_TREE -> beginCapture(request, perfCtx) ?: EmptyCoroutineContext
        ProtocolMethods.UI_LOCATE -> SessionNodes(null, bindings, this)
        ProtocolMethods.RUNTIME_EVAL -> objects + SessionNodes(null, bindings, this)
        else -> EmptyCoroutineContext
    }

    @Synchronized
    fun publish(capture: SessionNodes, next: NodeBindings) {
        if (pending !== capture) throw MobileUseException(ErrorCode.TIMEOUT, "Capture superseded")
        bindings = next
        pending = null
    }

    @Synchronized
    fun discard(capture: SessionNodes) {
        if (pending === capture) pending = null
    }

    @Synchronized
    fun clear() {
        pending = null
        bindings = NodeBindings(emptyMap(), 0)
        objects = SessionObjects()
    }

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
        val targets = options.targetIds
        if (targets != null && (targets.isEmpty() || targets.any { it <= 0 })) return null
        return SessionNodes(options, bindings, this).also { pending = it }
    }
}

internal class RpcSession(
    private val router: RpcRouter,
) {
    private val state = SessionState()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val inFlight = ConcurrentHashMap<String, Job>()

    fun launch(
        request: RpcRequest,
        onResponse: (ByteArray) -> Unit,
    ): Job = launch(request, null, onResponse)

    fun launch(
        request: RpcRequest,
        perfCtx: PerformanceContext?,
        onResponse: (ByteArray) -> Unit,
    ): Job {
        // Order competing captures on the reader thread before coroutine dispatch.
        val prepared = state.prepare(request, perfCtx)
        val job = scope.launch(context = perfCtx ?: EmptyCoroutineContext, start = CoroutineStart.LAZY) {
            val responseBytes = router.dispatchEncoded(request, prepared)
            ensureActive()
            onResponse(responseBytes)
        }
        // Register synchronously on the reader thread so a following RpcCancel cannot race ahead of launch.
        inFlight[request.id] = job
        job.invokeOnCompletion { cause ->
            if (cause != null && request.method == ProtocolMethods.UI_GET_TREE) prepared[SessionNodes]?.invalidate()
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
        state.clear()
        inFlight.clear()
    }
}

class RpcRouter {
    private val direct = SessionState()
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
            prepared = direct.prepare(request, currentPerformanceContext()),
            onError = { it },
        ) { module, methodName, params ->
            RpcSuccessResponse(id = request.id, result = module.handle(methodName, params))
        }

    suspend fun dispatchEncoded(request: RpcRequest): ByteArray =
        dispatchEncoded(request, direct.prepare(request, currentPerformanceContext()))

    internal suspend fun dispatchEncoded(request: RpcRequest, prepared: CoroutineContext): ByteArray =
        execute(
            request = request,
            prepared = prepared,
            onError = ::encodeResponse,
        ) { module, methodName, params ->
            module.handleStream(request.id, methodName, params)
                ?: encodeResponse(
                    RpcSuccessResponse(id = request.id, result = module.handle(methodName, params)),
                )
        }

    private suspend fun <T> execute(
        request: RpcRequest,
        prepared: CoroutineContext,
        onError: (RpcErrorResponse) -> T,
        invoke: suspend (MobileUseModule, String, Map<String, JsonValue>) -> T,
    ): T {
        val perfCtx = currentPerformanceContext()
        val capture = prepared[SessionNodes]?.takeIf { request.method == ProtocolMethods.UI_GET_TREE }
        fun reject(code: ErrorCode, message: String): T {
            capture?.invalidate()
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
            val result = withTimeout(timeoutMs) {
                val params = request.params.orEmpty()
                if (prepared === EmptyCoroutineContext) invoke(module, methodName, params)
                else withContext(prepared) { invoke(module, methodName, params) }
            }
            currentCoroutineContext().ensureActive()
            if (result is ByteArray && result.size > ProtocolConstants.MAX_FRAME_BYTES) capture?.invalidate()
            else capture?.publish()
            result
        } catch (t: Throwable) {
            capture?.invalidate()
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
        direct.clear()
        for (module in modules.values) {
            module.onDetach()
        }
        modules.clear()
    }

    companion object {
        const val DEFAULT_TIMEOUT_MS: Long = 10_000L
    }
}
