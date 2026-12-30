package io.github.mimichunterz.mobileuse.core

import android.app.Application
import android.view.View
import android.view.inputmethod.InputConnection
import io.github.mimichunterz.mobileuse.protocol.AndroidEvalParams
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.EvalErrorData
import io.github.mimichunterz.mobileuse.protocol.EvalReleaseParams
import io.github.mimichunterz.mobileuse.protocol.EvalReleaseResult
import io.github.mimichunterz.mobileuse.protocol.EvalValue
import io.github.mimichunterz.mobileuse.protocol.FlutterEvalCloseParams
import io.github.mimichunterz.mobileuse.protocol.FlutterEvalResolveParams
import io.github.mimichunterz.mobileuse.protocol.FlutterEvalResolveResult
import io.github.mimichunterz.mobileuse.protocol.InputEditErrorData
import io.github.mimichunterz.mobileuse.protocol.InputEditResult
import io.github.mimichunterz.mobileuse.protocol.InputFillParams
import io.github.mimichunterz.mobileuse.protocol.InputPerformEditorActionParams
import io.github.mimichunterz.mobileuse.protocol.InputTypeParams
import io.github.mimichunterz.mobileuse.protocol.UiGetTreeParams
import io.github.mimichunterz.mobileuse.protocol.UiGetTreeResult
import io.github.mimichunterz.mobileuse.protocol.UiLocateParams
import io.github.mimichunterz.mobileuse.protocol.UiLocateResult
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

class MobileUseException(
    val code: ErrorCode,
    override val message: String,
    val data: EvalErrorData? = null,
) : RuntimeException(message)

class InputEditException(
    val code: ErrorCode,
    override val message: String,
    val data: InputEditErrorData,
) : RuntimeException(message)

class MobileUseContext(
    val application: Application,
    val foregroundTracker: ForegroundTracker,
    val providers: List<NodeProvider>,
    val adapters: List<NodeAdapter<*>>,
)

fun ensureRequestActive(isActive: () -> Boolean) {
    if (!isActive()) {
        throw MobileUseException(ErrorCode.TIMEOUT, "Request cancelled")
    }
}

suspend fun currentRequestCheck(): () -> Unit = currentCoroutineContext()::ensureActive

class RequestContext(
    val registry: NodeRegistry,
    val isActive: () -> Boolean,
    val perf: PerformanceContext? = null,
) {
    fun checkActive() {
        ensureRequestActive(isActive)
    }
}

class EvalRequestContext(
    val registry: NodeRegistry,
    val objects: SessionObjects,
    val isActive: () -> Boolean,
    val perf: PerformanceContext? = null,
) {
    fun checkActive() {
        ensureRequestActive(isActive)
    }
}

interface UiService {
    suspend fun getTree(params: UiGetTreeParams, context: RequestContext): UiGetTreeResult
    suspend fun locate(params: UiLocateParams, context: RequestContext): UiLocateResult
}

interface EvalService {
    suspend fun evaluate(params: AndroidEvalParams, context: EvalRequestContext): EvalValue
}

interface InputService {
    suspend fun type(params: InputTypeParams, isActive: () -> Boolean): InputEditResult
    suspend fun fill(params: InputFillParams, isActive: () -> Boolean): InputEditResult
    suspend fun performEditorAction(params: InputPerformEditorActionParams, isActive: () -> Boolean): InputEditResult
}

interface InputConnectionGuard {
    fun checkInputConnection(view: View, connection: InputConnection)
}

interface FlutterEvalService {
    suspend fun flutterResolve(
        params: FlutterEvalResolveParams,
        isActive: () -> Boolean,
        evalHandle: (Int) -> WeakEvalHandle?,
    ): FlutterEvalResolveResult
    suspend fun flutterRelease(params: EvalReleaseParams, isActive: () -> Boolean): EvalReleaseResult
    fun flutterClose(params: FlutterEvalCloseParams)
}
