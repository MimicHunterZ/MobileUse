package io.github.mimichunterz.mobileuse.flutter

import io.github.mimichunterz.mobileuse.core.FlutterEvalService
import io.github.mimichunterz.mobileuse.core.MainThread
import io.github.mimichunterz.mobileuse.core.MobileUseException
import io.github.mimichunterz.mobileuse.core.RequestContext
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.EvalErrorData
import io.github.mimichunterz.mobileuse.protocol.EvalExecution
import io.github.mimichunterz.mobileuse.protocol.EvalNode
import io.github.mimichunterz.mobileuse.protocol.EvalObject
import io.github.mimichunterz.mobileuse.protocol.EvalUnbound
import io.github.mimichunterz.mobileuse.protocol.FlutterEvalReleaseParams
import io.github.mimichunterz.mobileuse.protocol.FlutterEvalReleaseResult
import io.github.mimichunterz.mobileuse.protocol.FlutterEvalResolveParams
import io.github.mimichunterz.mobileuse.protocol.FlutterEvalResolveResult

public class AndroidFlutterEvalService internal constructor(
    private val activeChannels: () -> List<FlutterEvalChannel>,
    private val runOnMain: suspend (() -> FlutterEvalChannel?) -> FlutterEvalChannel?,
) : FlutterEvalService {
    public constructor() : this(
        activeChannels = { MobileUsePlugin.activePlugins() },
        runOnMain = { block -> MainThread.run(block) },
    )

    override suspend fun flutterResolve(
        params: FlutterEvalResolveParams,
        context: RequestContext,
    ): FlutterEvalResolveResult {
        context.checkActive()
        if (params.session <= 0) {
            throw notStarted(ErrorCode.INVALID_ARGS, "Invalid Flutter eval session")
        }
        val pinTtlMs = params.pinTtlMs
        if (pinTtlMs != null && pinTtlMs <= 0) {
            throw notStarted(ErrorCode.INVALID_ARGS, "Invalid Flutter eval pin TTL")
        }
        val effectiveSession = if (context.sessionId > 0) context.sessionId else params.session
        val effectiveParams = if (effectiveSession == params.session) params else params.copy(session = effectiveSession)
        return when (val target = effectiveParams.target) {
            EvalUnbound -> resolveUnbound(effectiveParams, context)
            is EvalObject -> resolveObject(effectiveParams, context)
            is EvalNode -> resolveNode(target.localId, effectiveParams, context)
        }
    }

    override suspend fun flutterRelease(
        params: FlutterEvalReleaseParams,
        context: RequestContext,
    ): FlutterEvalReleaseResult {
        context.checkActive()
        if (params.pinId.isEmpty()) {
            throw notStarted(ErrorCode.INVALID_ARGS, "Invalid Flutter eval release request")
        }
        val channels = activeChannels().filter { it.ready }
        for (channel in channels) {
            context.checkActive()
            val result = sendEvalRelease(channel, params)
            if (result.released) return result
        }
        return FlutterEvalReleaseResult(released = false)
    }

    private suspend fun resolveUnbound(
        params: FlutterEvalResolveParams,
        context: RequestContext,
    ): FlutterEvalResolveResult {
        val channels = activeChannels()
        if (channels.isEmpty()) {
            throw notStarted(
                ErrorCode.NOT_FOUND,
                "No active Flutter engine attached. Use --runtime native to evaluate in the native runtime.",
            )
        }
        if (channels.size > 1) {
            val candidates = channels.mapIndexed { index, channel ->
                context.checkActive()
                if (!channel.ready) {
                    "engine#${index + 1} (not ready)"
                } else {
                    try {
                        sendEvalResolve(channel, params).isolateId
                    } catch (_: MobileUseException) {
                        "engine#${index + 1}"
                    }
                }
            }
            throw notStarted(
                ErrorCode.AMBIGUOUS,
                "Multiple active Flutter engines attached (${channels.size}): ${candidates.joinToString(", ")}; bind a @ref or object handle.",
            )
        }
        return sendEvalResolve(channels.single(), params)
    }

    private suspend fun resolveObject(
        params: FlutterEvalResolveParams,
        context: RequestContext,
    ): FlutterEvalResolveResult {
        val channels = activeChannels()
        if (channels.isEmpty()) {
            throw notStarted(
                ErrorCode.NOT_FOUND,
                "No active Flutter engine attached. Use --runtime native to evaluate in the native runtime.",
            )
        }
        val readyChannels = channels.filter { it.ready }
        if (readyChannels.isEmpty()) {
            throw notStarted(ErrorCode.NOT_FOUND, "Flutter bridge channel is not ready yet")
        }
        for (channel in readyChannels) {
            context.checkActive()
            try {
                return sendEvalResolve(channel, params)
            } catch (e: MobileUseException) {
                if (e.code != ErrorCode.STALE_REF) throw e
            }
        }
        throw notStarted(ErrorCode.STALE_REF, "Object collected or session changed")
    }

    private suspend fun resolveNode(
        localId: Int,
        params: FlutterEvalResolveParams,
        context: RequestContext,
    ): FlutterEvalResolveResult {
        if (localId <= 0) {
            throw notStarted(ErrorCode.INVALID_ARGS, "Invalid eval node")
        }
        val handle = try {
            context.registry.evalHandle(localId)
        } catch (e: MobileUseException) {
            throw MobileUseException(e.code, e.message, EvalErrorData(execution = EvalExecution.NOT_STARTED))
        }
        val flutterHandle = handle as? FlutterEvalTarget
            ?: throw notStarted(ErrorCode.INVALID_ARGS, "Target @$localId is not a Flutter node")
        val channel = runOnMain {
            context.checkActive()
            flutterHandle.resolveChannel()
        } ?: throw notStarted(ErrorCode.STALE_REF, "Flutter host or engine is no longer current")
        return sendEvalResolve(
            channel,
            FlutterEvalResolveParams(
                target = EvalNode(localId = flutterHandle.elementId),
                session = params.session,
                pinTtlMs = params.pinTtlMs,
            ),
        )
    }

    private fun notStarted(code: ErrorCode, message: String): MobileUseException =
        MobileUseException(code, message, EvalErrorData(execution = EvalExecution.NOT_STARTED))
}
