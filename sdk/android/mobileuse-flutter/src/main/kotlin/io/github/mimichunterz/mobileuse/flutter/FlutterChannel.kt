package io.github.mimichunterz.mobileuse.flutter

import android.os.Handler
import android.os.Looper
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import io.github.mimichunterz.mobileuse.core.MobileUseException
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.EvalErrorData
import io.github.mimichunterz.mobileuse.protocol.EvalExecution
import io.github.mimichunterz.mobileuse.protocol.EvalReleaseParams
import io.github.mimichunterz.mobileuse.protocol.EvalReleaseResult
import io.github.mimichunterz.mobileuse.protocol.FlutterCallSite
import io.github.mimichunterz.mobileuse.protocol.FlutterEvalResolveParams
import io.github.mimichunterz.mobileuse.protocol.FlutterEvalResolveResult
import io.github.mimichunterz.mobileuse.protocol.FlutterLocation
import io.github.mimichunterz.mobileuse.protocol.FlutterSourceTable
import io.github.mimichunterz.mobileuse.protocol.LocationUnavailable
import io.github.mimichunterz.mobileuse.protocol.RawNode
import io.github.mimichunterz.mobileuse.protocol.UiLocateResult
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.suspendCancellableCoroutine

internal fun sendTreeRequest(
    engine: FlutterEngine,
    onResult: (Result<String>) -> Unit,
) {
    val plugin = engine.plugins.get(MobileUsePlugin::class.java) as? MobileUsePlugin
    if (plugin != null && !plugin.ready) {
        throw MobileUseException(ErrorCode.NOT_FOUND, "Flutter snapshot channel not ready")
    }
    val channel = MethodChannel(engine.dartExecutor.binaryMessenger, FlutterSnapshotPayload.CHANNEL)
    channel.invokeMethod(FlutterSnapshotPayload.METHOD, null, object : MethodChannel.Result {
        override fun success(result: Any?) {
            if (result is String) onResult(Result.success(result))
            else error("decode", "Invalid Flutter snapshot", null)
        }

        override fun error(code: String, message: String?, details: Any?) {
            onResult(Result.failure(IllegalStateException("Flutter $code: $message")))
        }

        override fun notImplemented() = error("missing", "Flutter snapshot channel unavailable", null)
    })
}

internal interface FlutterEvalChannel {
    val ready: Boolean
    fun invoke(method: String, arguments: Any?, result: MethodChannel.Result)
}

internal fun mapFlutterChannelError(code: String, message: String?): MobileUseException {
    val parsed = ErrorCode.entries.firstOrNull { it.wireValue == code } ?: ErrorCode.INTERNAL
    val text = message?.takeIf { it.isNotEmpty() } ?: "Flutter channel error: $code"
    val data = if (parsed == ErrorCode.EVAL_FAILED) {
        EvalErrorData(execution = EvalExecution.FAILED)
    } else {
        EvalErrorData(execution = EvalExecution.NOT_STARTED)
    }
    return MobileUseException(parsed, text, data)
}

internal fun evalNotStarted(code: ErrorCode, message: String): MobileUseException =
    MobileUseException(code, message, EvalErrorData(execution = EvalExecution.NOT_STARTED))

private suspend fun invokeEvalMethod(
    channel: FlutterEvalChannel,
    method: String,
    payload: String,
): String {
    if (!channel.ready) {
        throw evalNotStarted(ErrorCode.NOT_FOUND, "Flutter bridge channel is not ready yet")
    }
    return suspendCancellableCoroutine { cont ->
        val callback = object : MethodChannel.Result {
            override fun success(result: Any?) {
                if (!cont.isActive) return
                if (result is String) {
                    cont.resume(result)
                } else {
                    cont.resumeWithException(
                        evalNotStarted(ErrorCode.PROTOCOL_MISMATCH, "Invalid Flutter $method payload"),
                    )
                }
            }

            override fun error(code: String, message: String?, details: Any?) {
                if (!cont.isActive) return
                cont.resumeWithException(mapFlutterChannelError(code, message))
            }

            override fun notImplemented() {
                if (!cont.isActive) return
                cont.resumeWithException(
                    evalNotStarted(ErrorCode.UNSUPPORTED, "Flutter $method channel is unavailable"),
                )
            }
        }
        val mainLooper = try {
            Looper.getMainLooper()
        } catch (_: Throwable) {
            null
        }
        if (mainLooper == null || Looper.myLooper() === mainLooper) {
            channel.invoke(method, payload, callback)
        } else {
            Handler(mainLooper).post {
                if (cont.isActive) channel.invoke(method, payload, callback)
            }
        }
    }
}

private suspend fun <T> sendEval(
    method: String,
    payload: String,
    fallbackMessage: String,
    decode: (String) -> T,
    invoke: suspend (String, String) -> String,
): T = try {
    decode(invoke(method, payload))
} catch (e: FlutterDecodeException) {
    throw evalNotStarted(ErrorCode.PROTOCOL_MISMATCH, e.message ?: fallbackMessage)
}

internal suspend fun sendEvalResolve(
    channel: FlutterEvalChannel,
    params: FlutterEvalResolveParams,
): FlutterEvalResolveResult = sendEvalResolve(params) { method, payload ->
    invokeEvalMethod(channel, method, payload)
}

internal suspend fun sendEvalResolve(
    params: FlutterEvalResolveParams,
    runOnMain: suspend (suspend () -> String) -> String,
    resolveChannel: () -> FlutterEvalChannel?,
): FlutterEvalResolveResult = sendEvalResolve(params) { method, payload ->
    runOnMain {
        val channel = resolveChannel()
            ?: throw evalNotStarted(ErrorCode.STALE_REF, "Flutter host or engine is no longer current")
        invokeEvalMethod(channel, method, payload)
    }
}

private suspend fun sendEvalResolve(
    params: FlutterEvalResolveParams,
    invoke: suspend (String, String) -> String,
): FlutterEvalResolveResult = sendEval(
    method = FlutterEvalPayload.EVAL_RESOLVE,
    payload = FlutterEvalPayload.encodeResolveParams(params),
    fallbackMessage = "Invalid Flutter eval resolve response",
    decode = FlutterEvalPayload::decodeResolveResult,
    invoke = invoke,
)

internal suspend fun sendEvalRelease(
    channel: FlutterEvalChannel,
    params: EvalReleaseParams,
): EvalReleaseResult = sendEval(
    method = FlutterEvalPayload.EVAL_RELEASE,
    payload = FlutterEvalPayload.encodeReleaseParams(params),
    fallbackMessage = "Invalid Flutter eval release response",
    decode = FlutterEvalPayload::decodeReleaseResult,
) { method, payload -> invokeEvalMethod(channel, method, payload) }

internal class FlutterSources(
    private val table: FlutterSourceTable,
    roots: List<RawNode>,
    elementCount: Int,
    checkActive: () -> Unit,
) {
    private val parents = IntArray(table.byNode.size)

    init {
        if (table.byNode.isEmpty() && (table.sites.isNotEmpty() || table.files.isNotEmpty())) {
            throw FlutterDecodeException("Invalid Flutter source table")
        }
        for (file in table.files) {
            checkActive()
            if (file.isEmpty()) throw FlutterDecodeException("Invalid Flutter source file")
        }
        for (site in table.sites) {
            checkActive()
            if (site.fileIndex !in table.files.indices || site.line <= 0 || site.column <= 0 || site.call.isEmpty()) {
                throw FlutterDecodeException("Invalid Flutter source site")
            }
        }
        var count = 0
        fun visit(node: RawNode, parent: Int) {
            checkActive()
            count++
            if (node.id != count) throw FlutterDecodeException("Unexpected Flutter node id: ${node.id}")
            if (parents.isNotEmpty()) {
                if (count > parents.size) throw FlutterDecodeException("Missing Flutter source entry")
                if (table.byNode[count - 1] !in 0..table.sites.size) {
                    throw FlutterDecodeException("Invalid Flutter source index")
                }
                parents[count - 1] = parent
            }
            node.children?.forEach { visit(it, node.id) }
        }
        roots.forEach { visit(it, 0) }
        if (count != elementCount) throw FlutterDecodeException("Mismatched Flutter element count")
        if (parents.isNotEmpty() && count != parents.size) throw FlutterDecodeException("Extra Flutter source entry")
    }

    fun locate(id: Int, checkActive: () -> Unit): UiLocateResult {
        if (parents.isEmpty()) return LocationUnavailable("Flutter widget creation tracking is disabled")
        val calls = mutableListOf<FlutterCallSite>()
        var current = id
        var depth = 0
        while (current > 0) {
            checkActive()
            val index = table.byNode[current - 1]
            if (index > 0) {
                val site = table.sites[index - 1]
                if (depth == 0 || site.local) {
                    calls.add(FlutterCallSite(table.files[site.fileIndex], site.line, site.column, site.call, site.local, depth))
                }
            }
            current = parents[current - 1]
            depth++
        }
        return if (calls.isEmpty()) LocationUnavailable("No Flutter creation location") else FlutterLocation(calls)
    }
}

internal data class FlutterSnapshot(
    val roots: List<RawNode>,
    val sources: FlutterSources,
    val isolateId: String,
    val elementIds: List<Int>,
    val elementKeys: List<String>,
    val liveKeys: Set<String>,
)

internal fun decodeTree(json: String, checkActive: () -> Unit): FlutterSnapshot {
    val payload = FlutterSnapshotPayload.decode(json, checkActive)
    val roots = payload.nodes
    val table = payload.sources
    val elements = payload.elements
    if (elements.isolateId.isEmpty() || elements.viewId < 0) {
        throw FlutterDecodeException("Invalid Flutter element owner")
    }
    val liveKeys = HashSet<String>()
    fun register(id: Int): String {
        checkActive()
        val key = "${elements.isolateId}:${elements.viewId}:$id"
        if (id <= 0 || !liveKeys.add(key)) throw FlutterDecodeException("Invalid Flutter element id: $id")
        return key
    }
    val keys = elements.byNode.map(::register)
    elements.retained.forEach(::register)
    val sources = FlutterSources(table, roots, keys.size, checkActive)
    return FlutterSnapshot(roots, sources, elements.isolateId, elements.byNode, keys, liveKeys)
}
