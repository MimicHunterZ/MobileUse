package io.github.mimichunterz.mobileuse.flutter

import io.github.mimichunterz.mobileuse.core.FlutterEvalService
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

public class AndroidFlutterEvalService : FlutterEvalService {
    override suspend fun flutterResolve(
        params: FlutterEvalResolveParams,
        context: RequestContext,
    ): FlutterEvalResolveResult {
        context.checkActive()
        if (params.session <= 0) {
            throw MobileUseException(
                ErrorCode.INVALID_ARGS,
                "Invalid Flutter eval session",
                EvalErrorData(execution = EvalExecution.NOT_STARTED),
            )
        }
        val plugins = MobileUsePlugin.activePlugins()
        if (plugins.isEmpty()) {
            throw MobileUseException(
                ErrorCode.NOT_FOUND,
                "No active Flutter engine attached. Use --runtime native to evaluate in the native runtime.",
                EvalErrorData(execution = EvalExecution.NOT_STARTED),
            )
        }
        return when (val target = params.target) {
            EvalUnbound -> {
                if (plugins.size > 1) {
                    throw MobileUseException(
                        ErrorCode.AMBIGUOUS,
                        "Multiple active Flutter engines attached (${plugins.size}); bind a @ref or object handle.",
                        EvalErrorData(execution = EvalExecution.NOT_STARTED),
                    )
                }
                sendEvalResolve(plugins.single(), params)
            }
            is EvalObject -> {
                for (plugin in plugins) {
                    context.checkActive()
                    try {
                        return sendEvalResolve(plugin, params)
                    } catch (e: MobileUseException) {
                        if (e.code != ErrorCode.STALE_REF) throw e
                    }
                }
                throw MobileUseException(
                    ErrorCode.STALE_REF,
                    "Object collected or session changed",
                    EvalErrorData(execution = EvalExecution.NOT_STARTED),
                )
            }
            is EvalNode -> {
                if (target.localId <= 0) {
                    throw MobileUseException(
                        ErrorCode.INVALID_ARGS,
                        "Invalid eval node",
                        EvalErrorData(execution = EvalExecution.NOT_STARTED),
                    )
                }
                throw MobileUseException(
                    ErrorCode.UNSUPPORTED,
                    "Flutter node target binding is not wired yet",
                    EvalErrorData(execution = EvalExecution.NOT_STARTED),
                )
            }
        }
    }

    override suspend fun flutterRelease(
        params: FlutterEvalReleaseParams,
        context: RequestContext,
    ): FlutterEvalReleaseResult {
        context.checkActive()
        if (params.pinId.isEmpty()) {
            throw MobileUseException(
                ErrorCode.INVALID_ARGS,
                "Invalid Flutter eval release request",
                EvalErrorData(execution = EvalExecution.NOT_STARTED),
            )
        }
        val plugins = MobileUsePlugin.activePlugins()
        for (plugin in plugins) {
            context.checkActive()
            val result = sendEvalRelease(plugin, params)
            if (result.released) return result
        }
        return FlutterEvalReleaseResult(released = false)
    }
}
