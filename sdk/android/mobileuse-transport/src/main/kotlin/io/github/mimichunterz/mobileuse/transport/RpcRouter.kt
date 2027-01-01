package io.github.mimichunterz.mobileuse.transport

import io.github.mimichunterz.mobileuse.core.EvalService
import io.github.mimichunterz.mobileuse.core.FlutterEvalService
import io.github.mimichunterz.mobileuse.core.InputEditException
import io.github.mimichunterz.mobileuse.core.InputService
import io.github.mimichunterz.mobileuse.core.MobileUseException
import io.github.mimichunterz.mobileuse.core.NodeBindings
import io.github.mimichunterz.mobileuse.core.NodeRegistry
import io.github.mimichunterz.mobileuse.core.PerfRpcStatus
import io.github.mimichunterz.mobileuse.core.PerformanceContext
import io.github.mimichunterz.mobileuse.core.SessionObjects
import io.github.mimichunterz.mobileuse.core.UiService
import io.github.mimichunterz.mobileuse.core.currentPerformanceContext
import io.github.mimichunterz.mobileuse.core.ensureRequestActive
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.FlutterEvalCloseParams
import io.github.mimichunterz.mobileuse.protocol.FlutterEvalResolveParams
import io.github.mimichunterz.mobileuse.protocol.FlutterEvalResolveResult
import io.github.mimichunterz.mobileuse.protocol.FlutterEvalResolveRpcParams
import io.github.mimichunterz.mobileuse.protocol.ModuleDescriptor
import io.github.mimichunterz.mobileuse.protocol.ProtocolConstants
import io.github.mimichunterz.mobileuse.protocol.ProtocolMethods
import io.github.mimichunterz.mobileuse.protocol.UiGetTreeParams
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger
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

// Capture the reader-thread view of the session, before a competing request can publish.
internal class PreparedCall(
    val request: RpcRequest,
    private val session: SessionState,
    private val previous: NodeBindings,
    val objects: SessionObjects,
    val options: UiGetTreeParams?,
) {
    val registry by lazy { NodeRegistry(previous) }
    val active: Boolean get() = options == null || session.pending === this

    fun invalidate() = session.discard(this)

    suspend fun publish() {
        val bindings = registry.bindings()
        currentCoroutineContext().ensureActive()
        session.publish(this, bindings)
    }

    suspend fun resolveFlutter(
        service: FlutterEvalService,
        params: FlutterEvalResolveRpcParams,
        callerActive: () -> Boolean,
    ): FlutterEvalResolveResult {
        val sessionId = session.beginFlutterEval(service, callerActive)
        return service.flutterResolve(
            FlutterEvalResolveParams(params.target, sessionId, params.pinTtlMs),
            callerActive,
            previous::evalHandle,
        )
    }
}

internal class SessionState {
    private val sessionId = nextSessionId.incrementAndGet()
    private var flutter: FlutterEvalService? = null
    private var bindings = NodeBindings.EMPTY
    private var objects = SessionObjects()

    @Volatile
    var pending: PreparedCall? = null
        private set

    @Synchronized
    fun prepare(request: RpcRequest, perfCtx: PerformanceContext?): PreparedCall {
        val options = captureOptions(request, perfCtx)
        val call = PreparedCall(request, this, bindings, objects, options)
        if (options != null) pending = call
        return call
    }

    @Synchronized
    fun publish(capture: PreparedCall, next: NodeBindings) {
        if (pending !== capture) throw MobileUseException(ErrorCode.TIMEOUT, "Capture superseded")
        bindings = next
        pending = null
    }

    @Synchronized
    fun discard(capture: PreparedCall) {
        if (pending === capture) pending = null
    }

    @Synchronized
    fun beginFlutterEval(service: FlutterEvalService, isActive: () -> Boolean): Int {
        ensureRequestActive(isActive)
        flutter = service
        return sessionId
    }

    fun clear() {
        val closing = synchronized(this) {
            pending = null
            bindings = NodeBindings.EMPTY
            objects = SessionObjects()
            flutter.also { flutter = null }
        }
        closing?.flutterClose(FlutterEvalCloseParams(sessionId))
    }

    private fun captureOptions(request: RpcRequest, perfCtx: PerformanceContext?): UiGetTreeParams? {
        if (request.method != ProtocolMethods.UI_GET_TREE) return null
        if (request.timeoutMs?.let { it <= 0 } == true) return null
        val start = perfCtx?.let { System.nanoTime() }
        return try {
            GeneratedWireCodec.decodeUiGetTreeParams(request.params)
        } catch (_: ProtocolDecodeException) {
            null
        } finally {
            if (perfCtx != null && start != null) perfCtx.addDecodeNs(System.nanoTime() - start)
        }
    }

    companion object {
        private val nextSessionId = AtomicInteger(0)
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
        perfCtx: PerformanceContext? = null,
        onResponse: (ByteArray) -> Unit,
    ): Job {
        // Order competing captures on the reader thread before coroutine dispatch.
        val prepared = state.prepare(request, perfCtx)
        val job = scope.launch(context = perfCtx ?: EmptyCoroutineContext, start = CoroutineStart.LAZY) {
            val responseBytes = router.dispatchEncoded(prepared)
            ensureActive()
            onResponse(responseBytes)
        }
        // Register synchronously on the reader thread so a following RpcCancel cannot race ahead of launch.
        inFlight[request.id] = job
        job.invokeOnCompletion { cause ->
            if (cause != null && prepared.options != null) prepared.invalidate()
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

internal class RpcRouter(
    private val uiService: UiService,
    private val evalService: EvalService?,
    private val flutterEvalService: FlutterEvalService? = null,
    private val inputService: InputService? = null,
) {
    val modules: List<ModuleDescriptor> = GeneratedDispatcher.descriptors(
        evalService != null, flutterEvalService != null, inputService != null,
    )

    suspend fun dispatchEncoded(prepared: PreparedCall): ByteArray {
        val request = prepared.request
        val perfCtx = currentPerformanceContext()
        val capture = prepared.takeIf { it.options != null }
        fun reject(code: ErrorCode, message: String): ByteArray {
            capture?.invalidate()
            perfCtx?.markStatus(PerfRpcStatus.ERROR)
            return GeneratedWireCodec.encodeMessage(
                RpcErrorResponse(request.id, RpcError(code, message, data = null)),
            )
        }

        val methodError = GeneratedDispatcher.validateMethod(request.method, modules)
        if (methodError != null) {
            return reject(ErrorCode.UNSUPPORTED, methodError)
        }

        val timeoutMs = request.timeoutMs?.toLong() ?: DEFAULT_TIMEOUT_MS
        if (timeoutMs <= 0L) {
            return reject(ErrorCode.INVALID_ARGS, "Invalid timeoutMs: $timeoutMs")
        }

        return try {
            val result = withTimeout(timeoutMs) {
                val job = currentCoroutineContext()[Job]
                val callerActive: () -> Boolean = { job?.isActive != false && prepared.active }
                GeneratedDispatcher.dispatchEncoded(
                    prepared, callerActive, perfCtx,
                    uiService, evalService, flutterEvalService, inputService,
                )
            }
            currentCoroutineContext().ensureActive()
            if (result.size > ProtocolConstants.MAX_FRAME_BYTES) capture?.invalidate()
            else capture?.publish()
            result
        } catch (t: Throwable) {
            capture?.invalidate()
            if (!currentCoroutineContext().isActive) {
                throw (t as? CancellationException) ?: CancellationException(t.message, t)
            }
            val error = mapError(t)
            perfCtx?.markStatus(if (error.code == ErrorCode.TIMEOUT) PerfRpcStatus.TIMEOUT else PerfRpcStatus.ERROR)
            GeneratedWireCodec.encodeMessage(RpcErrorResponse(request.id, error))
        }
    }

    private fun mapError(t: Throwable): RpcError = when (t) {
        is InputEditException -> RpcError(t.code, t.message, GeneratedWireCodec.encodeInputEditErrorData(t.data).entries)
        is MobileUseException -> GeneratedWireCodec.error(t.code, t.message, t.data)
        is TimeoutCancellationException -> RpcError(code = ErrorCode.TIMEOUT, message = "Request timed out", data = null)
        is CancellationException -> RpcError(code = ErrorCode.TIMEOUT, message = "Request cancelled", data = null)
        else -> RpcError(code = ErrorCode.INTERNAL, message = t.message ?: t::class.java.simpleName, data = null)
    }

    companion object {
        const val DEFAULT_TIMEOUT_MS: Long = 10_000L
    }
}
