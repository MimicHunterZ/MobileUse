package io.github.mimichunterz.mobileuse.core

import io.github.mimichunterz.mobileuse.protocol.AndroidEvalParams
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.EvalErrorData
import io.github.mimichunterz.mobileuse.protocol.EvalExecution
import io.github.mimichunterz.mobileuse.protocol.EvalValue
import io.github.mimichunterz.mobileuse.protocol.JsonValue
import io.github.mimichunterz.mobileuse.protocol.ProtocolConstants
import io.github.mimichunterz.mobileuse.protocol.ProtocolDecodeException
import io.github.mimichunterz.mobileuse.protocol.ProtocolMethods
import io.github.mimichunterz.mobileuse.protocol.RpcCodec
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

interface MobileUseModule {
    val name: String
    val version: Int
    val methods: List<String>

    fun onAttach(context: MobileUseContext) {}
    fun onDetach() {}

    suspend fun handle(
        requestId: String,
        method: String,
        params: Map<String, JsonValue>,
    ): RpcSuccessResponse

    suspend fun handleStream(
        requestId: String,
        method: String,
        params: Map<String, JsonValue>,
    ): ByteArray? = null
}

abstract class UiRpcModule : MobileUseModule {
    final override val name = ProtocolMethods.UI_MODULE
    final override val version = 1
    final override val methods = listOf(GET_TREE, ProtocolMethods.UI_LOCATE_METHOD)

    protected abstract suspend fun locate(query: UiLocateParams): UiLocateResult
    protected abstract suspend fun getTree(callerActive: () -> Boolean, perfCtx: PerformanceContext?): UiGetTreeResult

    final override suspend fun handle(
        requestId: String,
        method: String,
        params: Map<String, JsonValue>,
    ): RpcSuccessResponse =
        when (method) {
            ProtocolMethods.UI_LOCATE_METHOD -> locate(decodeLocateParams(params)).asResponse(requestId)
            GET_TREE -> getTree(currentCallerActive(), currentPerformanceContext()).asResponse(requestId)
            else -> throw MobileUseException(ErrorCode.UNSUPPORTED, "Unsupported ui method: $method")
        }

    final override suspend fun handleStream(
        requestId: String,
        method: String,
        params: Map<String, JsonValue>,
    ): ByteArray? {
        if (method != GET_TREE) return null
        val callerActive = currentCallerActive()
        val perfCtx = currentPerformanceContext()
        val tree = getTree(callerActive, perfCtx)
        val estimated = currentNodeRegistry().currentSize.toLong() * 280L
        val capacity = minOf(maxOf(65536L, estimated), ProtocolConstants.MAX_FRAME_BYTES.toLong()).toInt()
        val encodeStart = if (perfCtx != null) System.nanoTime() else 0L
        val bytes = RpcCodec.encodeTree(
            id = requestId,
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

    private fun decodeLocateParams(params: Map<String, JsonValue>): UiLocateParams = try {
        RpcCodec.locate(params)
    } catch (_: ProtocolDecodeException) {
        throw MobileUseException(ErrorCode.INVALID_ARGS, "Invalid locate request")
    }

    private companion object {
        private const val GET_TREE = ProtocolMethods.UI_GET_TREE_METHOD
    }
}

abstract class EvalRpcModule : MobileUseModule {
    final override val name = ProtocolMethods.RUNTIME_MODULE
    final override val version = 1
    final override val methods = listOf(ProtocolMethods.RUNTIME_EVAL_METHOD)

    protected abstract suspend fun evaluate(query: AndroidEvalParams): EvalValue

    final override suspend fun handle(
        requestId: String,
        method: String,
        params: Map<String, JsonValue>,
    ): RpcSuccessResponse {
        val query = try {
            RpcCodec.eval(params)
        } catch (_: ProtocolDecodeException) {
            throw MobileUseException(ErrorCode.INVALID_ARGS, "Invalid eval request", EvalErrorData(EvalExecution.NOT_STARTED))
        }
        return evaluate(query).asResponse(requestId)
    }
}
