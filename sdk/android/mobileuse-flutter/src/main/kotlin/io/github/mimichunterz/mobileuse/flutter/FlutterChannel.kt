package io.github.mimichunterz.mobileuse.flutter

import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import io.github.mimichunterz.mobileuse.core.MobileUseException
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.FlutterCallSite
import io.github.mimichunterz.mobileuse.protocol.FlutterElementTable
import io.github.mimichunterz.mobileuse.protocol.FlutterLocation
import io.github.mimichunterz.mobileuse.protocol.FlutterSourceTable
import io.github.mimichunterz.mobileuse.protocol.LocationUnavailable
import io.github.mimichunterz.mobileuse.protocol.ProtocolDecodeException
import io.github.mimichunterz.mobileuse.protocol.UiLocateResult
import io.github.mimichunterz.mobileuse.protocol.JsonCodec
import io.github.mimichunterz.mobileuse.protocol.RawNode

internal fun sendTreeRequest(
    engine: FlutterEngine,
    onResult: (Result<String>) -> Unit,
) {
    val plugin = engine.plugins.get(MobileUsePlugin::class.java) as? MobileUsePlugin
    if (plugin != null && !plugin.ready) {
        throw MobileUseException(ErrorCode.NOT_FOUND, "Flutter snapshot channel not ready")
    }
    val channel = MethodChannel(engine.dartExecutor.binaryMessenger, MobileUsePlugin.CHANNEL)
    channel.invokeMethod("snapshot", null, object : MethodChannel.Result {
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

internal class FlutterSources(
    private val table: FlutterSourceTable,
    roots: List<RawNode>,
    elementCount: Int,
    checkActive: () -> Unit,
) {
    private val parents = IntArray(table.byNode.size)

    init {
        if (table.byNode.isEmpty() && (table.sites.isNotEmpty() || table.files.isNotEmpty())) {
            throw ProtocolDecodeException("Invalid Flutter source table")
        }
        for (file in table.files) {
            checkActive()
            if (file.isEmpty()) throw ProtocolDecodeException("Invalid Flutter source file")
        }
        for (site in table.sites) {
            checkActive()
            if (site.fileIndex !in table.files.indices || site.line <= 0 || site.column <= 0 || site.call.isEmpty()) {
                throw ProtocolDecodeException("Invalid Flutter source site")
            }
        }
        var count = 0
        fun visit(node: RawNode, parent: Int) {
            checkActive()
            count++
            if (node.id != count) throw ProtocolDecodeException("Unexpected Flutter node id: ${node.id}")
            if (parents.isNotEmpty()) {
                if (count > parents.size) throw ProtocolDecodeException("Missing Flutter source entry")
                if (table.byNode[count - 1] !in 0..table.sites.size) {
                    throw ProtocolDecodeException("Invalid Flutter source index")
                }
                parents[count - 1] = parent
            }
            node.children?.forEach { visit(it, node.id) }
        }
        roots.forEach { visit(it, 0) }
        if (count != elementCount) throw ProtocolDecodeException("Mismatched Flutter element count")
        if (parents.isNotEmpty() && count != parents.size) throw ProtocolDecodeException("Extra Flutter source entry")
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
    val elementKeys: List<String>,
    val liveKeys: Set<String>,
)

internal fun decodeTree(json: String, checkActive: () -> Unit): FlutterSnapshot {
    val payload = JsonCodec.asObject(JsonCodec.parse(json), "Flutter snapshot")
    checkActive()
    val roots = JsonCodec.asArray(payload.require("nodes", "Flutter snapshot"), "nodes").items.map(RawNode::fromJson)
    checkActive()
    val table = FlutterSourceTable.fromJson(payload.require("sources", "Flutter snapshot"))
    checkActive()
    val elements = FlutterElementTable.fromJson(payload.require("elements", "Flutter snapshot"))
    if (elements.isolateId.isEmpty() || elements.viewId < 0) {
        throw ProtocolDecodeException("Invalid Flutter element owner")
    }
    val liveKeys = HashSet<String>()
    fun register(id: Int): String {
        checkActive()
        val key = "${elements.isolateId}:${elements.viewId}:$id"
        if (id <= 0 || !liveKeys.add(key)) throw ProtocolDecodeException("Invalid Flutter element id: $id")
        return key
    }
    val keys = elements.byNode.map(::register)
    elements.retained.forEach(::register)
    val sources = FlutterSources(table, roots, keys.size, checkActive)
    return FlutterSnapshot(roots, sources, elements.isolateId, keys, liveKeys)
}
