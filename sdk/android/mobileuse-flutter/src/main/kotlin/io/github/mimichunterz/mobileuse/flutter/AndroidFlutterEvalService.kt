package io.github.mimichunterz.mobileuse.flutter

import android.os.Handler
import android.os.Looper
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
import io.github.mimichunterz.mobileuse.protocol.FlutterEvalCloseParams
import io.github.mimichunterz.mobileuse.protocol.FlutterEvalResolveParams
import io.github.mimichunterz.mobileuse.protocol.FlutterEvalResolveResult
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

public class AndroidFlutterEvalService internal constructor(
    private val activeChannels: () -> List<FlutterEvalChannel>,
    runOnMain: suspend (suspend () -> String) -> String,
) : FlutterEvalService {
    private val client = FlutterEvalClient(runOnMain)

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
            val result = client.send(FlutterEvalCall.release(params), isActive) { channel }
            if (result.released) return result
        }
        return EvalReleaseResult(released = false)
    }

    override fun flutterClose(params: FlutterEvalCloseParams) {
        Handler(Looper.getMainLooper()).post {
            val call = FlutterEvalCall.close(params)
            for (channel in activeChannels()) {
                if (!channel.ready) continue
                // An engine may detach during shutdown. Other engines still own session state.
                runCatching { channel.invoke(call, null) }
            }
        }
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
                        val candidate = client.send(FlutterEvalCall.resolve(params), isActive) { channel }
                        client.send(FlutterEvalCall.release(EvalReleaseParams(candidate.pinId)), isActive) { channel }
                        candidate.isolateId
                    } catch (_: MobileUseException) {
                        ensureRequestActive(isActive)
                        "engine#${index + 1}"
                    }
                }
            }
            throw evalNotStarted(
                ErrorCode.AMBIGUOUS,
                "Multiple active Flutter engines attached (${channels.size}): ${candidates.joinToString(", ")}; bind a @ref or object handle.",
            )
        }
        return client.send(FlutterEvalCall.resolve(params), isActive) { channels.single() }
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
                return client.send(FlutterEvalCall.resolve(params), isActive) { channel }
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
        val request = params.copy(target = EvalNode(localId = flutterHandle.elementId))
        return client.send(FlutterEvalCall.resolve(request), isActive, flutterHandle::resolveChannel)
    }
}
