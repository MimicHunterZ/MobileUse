package io.github.mimichunterz.mobileuse.flutter

import io.github.mimichunterz.mobileuse.core.FlutterEvalService
import io.github.mimichunterz.mobileuse.core.MobileUseException
import io.github.mimichunterz.mobileuse.core.WeakEvalHandle
import io.github.mimichunterz.mobileuse.core.ensureRequestActive
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.EvalNode
import io.github.mimichunterz.mobileuse.protocol.EvalObject
import io.github.mimichunterz.mobileuse.protocol.EvalReleaseParams
import io.github.mimichunterz.mobileuse.protocol.EvalReleaseResult
import io.github.mimichunterz.mobileuse.protocol.EvalUnbound
import io.github.mimichunterz.mobileuse.protocol.FlutterEvalResolveParams
import io.github.mimichunterz.mobileuse.protocol.FlutterEvalResolveResult
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

public class AndroidFlutterEvalService internal constructor(
    private val activeChannels: () -> List<FlutterEvalChannel>,
    private val runOnMain: suspend (suspend () -> String) -> String,
) : FlutterEvalService {
    public constructor() : this(
        activeChannels = { MobileUseBridge.activePlugins() },
        runOnMain = { block -> withContext(Dispatchers.Main.immediate) { block() } },
    )

    override suspend fun flutterResolve(
        params: FlutterEvalResolveParams,
        isActive: () -> Boolean,
        evalHandle: (Int) -> WeakEvalHandle?,
    ): FlutterEvalResolveResult {
        ensureRequestActive(isActive)
        if (params.session <= 0) {
            throw evalNotStarted(ErrorCode.INVALID_ARGS, "Invalid Flutter eval session")
        }
        val pinTtlMs = params.pinTtlMs
        if (pinTtlMs != null && pinTtlMs <= 0) {
            throw evalNotStarted(ErrorCode.INVALID_ARGS, "Invalid Flutter eval pin TTL")
        }
        return when (val target = params.target) {
            EvalUnbound -> resolveUnbound(params, isActive)
            is EvalObject -> resolveObject(params, isActive)
            is EvalNode -> resolveNode(target.localId, params, isActive, evalHandle)
        }
    }

    override suspend fun flutterRelease(
        params: EvalReleaseParams,
        isActive: () -> Boolean,
    ): EvalReleaseResult {
        ensureRequestActive(isActive)
        if (params.pinId.isEmpty()) {
            throw evalNotStarted(ErrorCode.INVALID_ARGS, "Invalid Flutter eval release request")
        }
        val channels = activeChannels().filter { it.ready }
        for (channel in channels) {
            ensureRequestActive(isActive)
            val result = sendEvalRelease(channel, params)
            if (result.released) return result
        }
        return EvalReleaseResult(released = false)
    }

    private suspend fun resolveUnbound(
        params: FlutterEvalResolveParams,
        isActive: () -> Boolean,
    ): FlutterEvalResolveResult {
        val channels = activeChannels()
        if (channels.isEmpty()) {
            throw evalNotStarted(
                ErrorCode.NOT_FOUND,
                "No active Flutter engine attached. Use --runtime native to evaluate in the native runtime.",
            )
        }
        if (channels.size > 1) {
            val candidates = channels.mapIndexed { index, channel ->
                ensureRequestActive(isActive)
                if (!channel.ready) {
                    "engine#${index + 1} (not ready)"
                } else {
                    try {
                        sendEvalResolve(params) { channel }.isolateId
                    } catch (_: MobileUseException) {
                        "engine#${index + 1}"
                    }
                }
            }
            throw evalNotStarted(
                ErrorCode.AMBIGUOUS,
                "Multiple active Flutter engines attached (${channels.size}): ${candidates.joinToString(", ")}; bind a @ref or object handle.",
            )
        }
        return sendEvalResolve(params) { channels.single() }
    }

    private suspend fun resolveObject(
        params: FlutterEvalResolveParams,
        isActive: () -> Boolean,
    ): FlutterEvalResolveResult {
        val channels = activeChannels()
        if (channels.isEmpty()) {
            throw evalNotStarted(ErrorCode.STALE_REF, "No active Flutter engine for this object")
        }
        val readyChannels = channels.filter { it.ready }
        if (readyChannels.isEmpty()) {
            throw evalNotStarted(ErrorCode.NOT_FOUND, "Flutter bridge channel is not ready yet")
        }
        for (channel in readyChannels) {
            ensureRequestActive(isActive)
            try {
                return sendEvalResolve(params) { channel }
            } catch (e: MobileUseException) {
                if (e.code != ErrorCode.STALE_REF) throw e
            }
        }
        throw evalNotStarted(ErrorCode.STALE_REF, "Object collected or session changed")
    }

    private suspend fun resolveNode(
        localId: Int,
        params: FlutterEvalResolveParams,
        isActive: () -> Boolean,
        evalHandle: (Int) -> WeakEvalHandle?,
    ): FlutterEvalResolveResult {
        if (localId <= 0) {
            throw evalNotStarted(ErrorCode.INVALID_ARGS, "Invalid eval node")
        }
        val handle = try {
            evalHandle(localId)
        } catch (e: MobileUseException) {
            throw evalNotStarted(e.code, e.message)
        }
        val flutterHandle = handle as? FlutterEvalTarget
            ?: throw evalNotStarted(ErrorCode.INVALID_ARGS, "Target @$localId is not a Flutter node")
        return sendEvalResolve(params.copy(target = EvalNode(localId = flutterHandle.elementId))) {
            ensureRequestActive(isActive)
            flutterHandle.resolveChannel()
        }
    }

    private suspend fun <T> sendEval(
        method: String,
        payload: String,
        fallbackMessage: String,
        decode: (String) -> T,
        resolveChannel: () -> FlutterEvalChannel?,
    ): T {
        val response = runOnMain {
            val channel = resolveChannel()
                ?: throw evalNotStarted(ErrorCode.STALE_REF, "Flutter host or engine is no longer current")
            invokeEvalMethod(channel, method, payload)
        }
        return try {
            decode(response)
        } catch (e: FlutterDecodeException) {
            throw evalNotStarted(ErrorCode.PROTOCOL_MISMATCH, e.message ?: fallbackMessage)
        }
    }

    private suspend fun sendEvalResolve(
        params: FlutterEvalResolveParams,
        resolveChannel: () -> FlutterEvalChannel?,
    ): FlutterEvalResolveResult = sendEval(
        method = FlutterEvalPayload.EVAL_RESOLVE,
        payload = FlutterEvalPayload.encodeResolveParams(params),
        fallbackMessage = "Invalid Flutter eval resolve response",
        decode = FlutterEvalPayload::decodeResolveResult,
        resolveChannel = resolveChannel,
    )

    private suspend fun sendEvalRelease(
        channel: FlutterEvalChannel,
        params: EvalReleaseParams,
    ): EvalReleaseResult = sendEval(
        method = FlutterEvalPayload.EVAL_RELEASE,
        payload = FlutterEvalPayload.encodeReleaseParams(params),
        fallbackMessage = "Invalid Flutter eval release response",
        decode = FlutterEvalPayload::decodeReleaseResult,
        resolveChannel = { channel },
    )
}
