package io.github.mimichunterz.mobileuse.flutter

import io.github.mimichunterz.mobileuse.protocol.FlutterCallSite
import io.github.mimichunterz.mobileuse.protocol.FlutterLocation
import io.github.mimichunterz.mobileuse.protocol.FlutterSourceSite
import io.github.mimichunterz.mobileuse.protocol.FlutterSourceTable
import io.github.mimichunterz.mobileuse.protocol.LocationUnavailable
import io.github.mimichunterz.mobileuse.protocol.JsonArray
import io.github.mimichunterz.mobileuse.protocol.JsonBool
import io.github.mimichunterz.mobileuse.protocol.JsonCodec
import io.github.mimichunterz.mobileuse.protocol.JsonNumber
import io.github.mimichunterz.mobileuse.protocol.JsonObject
import io.github.mimichunterz.mobileuse.protocol.JsonString
import io.github.mimichunterz.mobileuse.protocol.NodeState
import io.github.mimichunterz.mobileuse.protocol.NodeVisibilityBlocked
import io.github.mimichunterz.mobileuse.protocol.ProtocolDecodeException
import io.github.mimichunterz.mobileuse.protocol.RawNode
import io.github.mimichunterz.mobileuse.protocol.Rect
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

class FlutterChannelTest {
    private val disabled = FlutterSourceTable(emptyList(), emptyList(), emptyList())

    private fun payload(node: JsonObject, sources: FlutterSourceTable) = JsonCodec.stringify(
        JsonObject(mapOf("nodes" to JsonArray(listOf(node)), "sources" to sources.toJson())),
    )

    private val root = RawNode(
        id = 1,
        className = "flutter.RootWidget",
        simpleName = "RootWidget",
        bounds = Rect(0.0, 0.0, 100.0, 100.0),
        state = NodeState(enabled = true),
        actions = emptyList(),
        origin = "flutter",
    )

    @Test
    fun `decodeTree retains sibling order, fractional bounds and forward blocker references`() {
        val target = root.copy(
            id = 2,
            className = "flutter.Text",
            simpleName = "Text",
            bounds = Rect(0.25, 1.5, 20.0, 12.0),
            visibility = NodeVisibilityBlocked(byId = 3, byName = "AbsorbPointer", inferred = true),
        )
        val blocker = root.copy(id = 3, className = "flutter.AbsorbPointer", simpleName = "AbsorbPointer")
        val tree = root.copy(children = listOf(target, blocker))
        val json = payload(tree.toJson(), disabled)
        val snapshot = decodeTree(json) {}
        assertEquals(tree, snapshot.roots.single())
        assertEquals(LocationUnavailable("Flutter widget creation tracking is disabled"), snapshot.sources.locate(1) {})
    }

    @Test
    fun `retains repeated local sites and omits framework ancestors`() {
        val tree = (3 downTo 1).fold(root.copy(id = 4)) { child, id -> root.copy(id = id, children = listOf(child)) }
        val table = FlutterSourceTable(
            listOf("app.dart", "framework.dart"),
            listOf(FlutterSourceSite(0, 15, 8, "Card", true), FlutterSourceSite(1, 20, 9, "InkWell", false)),
            listOf(1, 1, 2, 2),
        )
        val snapshot = decodeTree(payload(tree.toJson(), table)) {}
        assertEquals(
            FlutterLocation(listOf(
                FlutterCallSite("framework.dart", 20, 9, "InkWell", false, 0),
                FlutterCallSite("app.dart", 15, 8, "Card", true, 2),
                FlutterCallSite("app.dart", 15, 8, "Card", true, 3),
            )),
            snapshot.sources.locate(4) {},
        )
        for (ids in listOf(listOf(1), listOf(1, 2, 3, 4), listOf(1, -1, 0, 0))) {
            assertFailsWith<ProtocolDecodeException> { decodeTree(payload(tree.toJson(), table.copy(byNode = ids))) {} }
        }
    }

    @Test
    fun `decodeTree rejects invalid field types and visibility variants`() {
        val fields = root.toJson().entries
        val invalidFields = listOf(
            "id" to JsonNumber.of(1.9),
            "visibility" to JsonObject(
                NodeVisibilityBlocked(2, "Overlay").toJson().entries + ("byId" to JsonNumber.of(2.5)),
            ),
            "visibility" to JsonObject(
                mapOf("kind" to JsonString("offscreen"), "direction" to JsonString("diagonal")),
            ),
            "state" to JsonObject(mapOf("enabled" to JsonBool(true), "focused" to JsonNumber.of(1))),
            "text" to JsonBool(false),
            "ext" to JsonArray(emptyList()),
        )
        for ((key, value) in invalidFields) {
            val node = JsonObject(fields + (key to value))
            val json = payload(node, disabled)
            assertFailsWith<ProtocolDecodeException>("$key=$value") { decodeTree(json) {} }
        }
    }

    @Test
    fun `decodeTree rejects malformed, non-array, and incomplete JSON`() {
        assertFailsWith<ProtocolDecodeException> { decodeTree("{not valid json") {} }
        assertFailsWith<ProtocolDecodeException> { decodeTree("{}") {} }
        assertFailsWith<ProtocolDecodeException> { decodeTree("[{}]") {} }
    }
}
