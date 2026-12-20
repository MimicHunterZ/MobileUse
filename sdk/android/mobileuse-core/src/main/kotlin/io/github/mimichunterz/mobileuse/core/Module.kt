package io.github.mimichunterz.mobileuse.core

import io.github.mimichunterz.mobileuse.protocol.AndroidEvalParams
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.EvalErrorData
import io.github.mimichunterz.mobileuse.protocol.EvalExecution
import io.github.mimichunterz.mobileuse.protocol.EvalValue
import io.github.mimichunterz.mobileuse.protocol.ProtocolConstants
import io.github.mimichunterz.mobileuse.protocol.ProtocolDecodeException
import io.github.mimichunterz.mobileuse.protocol.ProtocolMethods
import io.github.mimichunterz.mobileuse.protocol.RpcCodec
import io.github.mimichunterz.mobileuse.protocol.RpcRequest
import io.github.mimichunterz.mobileuse.protocol.RpcSuccessResponse
import io.github.mimichunterz.mobileuse.protocol.UiGetTreeResult
import io.github.mimichunterz.mobileuse.protocol.UiLocateParams
import io.github.mimichunterz.mobileuse.protocol.UiLocateResult
import io.github.mimichunterz.mobileuse.protocol.asResponse
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext

class MobileUseException(
    val code: ErrorCode,
    override val message: String,
    val data: EvalErrorData? = null,
) : RuntimeException(message)

suspend fun currentCallerActive(): () -> Boolean {
    val context = currentCoroutineContext()
    val job = context[Job]
    val nodes = context[SessionNodes]
    return { job?.isActive != false && nodes?.active != false }
}

fun ensureRequestActive(isActive: () -> Boolean) {
    if (!isActive()) {
        throw MobileUseException(ErrorCode.TIMEOUT, "Request cancelled")
    }
}

sealed class MobileUseModule {
    abstract val name: String
    abstract val version: Int
    abstract val methods: List<String>

    open fun onAttach(context: MobileUseContext) {}
    open fun onDetach() {}

    internal abstract suspend fun handle(
        request: RpcRequest,
        method: String,
    ): RpcSuccessResponse

    internal open suspend fun handleStream(
        request: RpcRequest,
        method: String,
    ): ByteArray? = null
}

abstract class UiRpcModule : MobileUseModule() {
    final override val name = ProtocolMethods.UI_MODULE
    final override val version = 1
    final override val methods = listOf(GET_TREE, ProtocolMethods.UI_LOCATE_METHOD)

    protected abstract suspend fun locate(query: UiLocateParams): UiLocateResult
    protected abstract suspend fun getTree(callerActive: () -> Boolean, perfCtx: PerformanceContext?): UiGetTreeResult

    internal final override suspend fun handle(
        request: RpcRequest,
        method: String,
    ): RpcSuccessResponse =
        when (method) {
            ProtocolMethods.UI_LOCATE_METHOD -> locate(decodeLocateParams(request)).asResponse(request.id)
            GET_TREE -> getTree(currentCallerActive(), currentPerformanceContext()).asResponse(request.id)
            else -> throw MobileUseException(ErrorCode.UNSUPPORTED, "Unsupported ui method: $method")
        }

    internal final override suspend fun handleStream(
        request: RpcRequest,
        method: String,
    ): ByteArray? {
        if (method != GET_TREE) return null
        val callerActive = currentCallerActive()
        val perfCtx = currentPerformanceContext()
        val tree = getTree(callerActive, perfCtx)
        val estimated = currentNodeRegistry().currentSize.toLong() * 280L
        val capacity = minOf(maxOf(65536L, estimated), ProtocolConstants.MAX_FRAME_BYTES.toLong()).toInt()
        val encodeStart = if (perfCtx != null) System.nanoTime() else 0L
        val bytes = RpcCodec.encodeTree(
            id = request.id,
            tree = tree,
            capacity = capacity,
            checkCancelled = { ensureRequestActive(callerActive) },
        )
        if (perfCtx != null) {
            perfCtx.recordEncode(
                durationNs = System.nanoTime() - encodeStart,
                frameBytes = bytes.size + 4,
            )
        }
        ensureRequestActive(callerActive)
        return bytes
    }

    private fun decodeLocateParams(request: RpcRequest): UiLocateParams = try {
        RpcCodec.locate(request)
    } catch (_: ProtocolDecodeException) {
        throw MobileUseException(ErrorCode.INVALID_ARGS, "Invalid locate request")
    }

    private companion object {
        private const val GET_TREE = ProtocolMethods.UI_GET_TREE_METHOD
    }
}

abstract class EvalRpcModule : MobileUseModule() {
    final override val name = ProtocolMethods.RUNTIME_MODULE
    final override val version = 1
    final override val methods = listOf(ProtocolMethods.RUNTIME_EVAL_METHOD)

    protected abstract suspend fun evaluate(query: AndroidEvalParams): EvalValue

    internal final override suspend fun handle(
        request: RpcRequest,
        method: String,
    ): RpcSuccessResponse {
        val query = try {
            RpcCodec.eval(request)
        } catch (_: ProtocolDecodeException) {
            throw MobileUseException(ErrorCode.INVALID_ARGS, "Invalid eval request", EvalErrorData(EvalExecution.NOT_STARTED))
        }
        return evaluate(query).asResponse(request.id)
    }
}
