package io.github.mimichunterz.mobileuse.flutter

import io.github.mimichunterz.mobileuse.protocol.FlutterCallSite
import io.github.mimichunterz.mobileuse.protocol.FlutterElementTable
import io.github.mimichunterz.mobileuse.protocol.FlutterLocation
import io.github.mimichunterz.mobileuse.protocol.FlutterNodeInfo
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
import kotlin.test.assertNotEquals

class FlutterChannelTest {
    private val disabled = FlutterSourceTable(emptyList(), emptyList(), emptyList())

    private fun elements(vararg ids: Int) = FlutterElementTable("isolates/1", 0, ids.toList(), emptyList())

    private fun payload(node: JsonObject, sources: FlutterSourceTable, elements: FlutterElementTable) = JsonCodec.stringify(
        JsonObject(mapOf("nodes" to JsonArray(listOf(node)), "sources" to sources.toJson(), "elements" to elements.toJson())),
    )

    private val root = RawNode(
        id = 1,
        className = "flutter.RootWidget",
        simpleName = "RootWidget",
        bounds = Rect(0.0, 0.0, 100.0, 100.0),
        state = NodeState(enabled = true),
        actions = emptyList(),
        origin = "flutter",
        flutter = FlutterNodeInfo(),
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
        val json = payload(tree.toJson(), disabled, elements(9, 5, 1))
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
        val elements = elements(100, 80, 70, 60)
        val snapshot = decodeTree(payload(tree.toJson(), table, elements)) {}
        assertEquals(
            FlutterLocation(listOf(
                FlutterCallSite("framework.dart", 20, 9, "InkWell", false, 0),
                FlutterCallSite("app.dart", 15, 8, "Card", true, 2),
                FlutterCallSite("app.dart", 15, 8, "Card", true, 3),
            )),
            snapshot.sources.locate(4) {},
        )
        for (ids in listOf(listOf(1), listOf(1, 2, 3, 4), listOf(1, -1, 0, 0))) {
            assertFailsWith<ProtocolDecodeException> { decodeTree(payload(tree.toJson(), table.copy(byNode = ids), elements)) {} }
        }
    }

    @Test
    fun `element keys follow identities across reorder and separate isolates and views`() {
        val tree = root.copy(children = listOf(root.copy(id = 2), root.copy(id = 3))).toJson()
        fun read(table: FlutterElementTable) = decodeTree(payload(tree, disabled, table)) {}
        val original = read(elements(10, 20, 30))
        val moved = read(elements(10, 30, 20).copy(retained = listOf(40)))
        assertEquals(original.elementKeys[1], moved.elementKeys[2])
        assertEquals(original.elementKeys[2], moved.elementKeys[1])
        assertEquals(4, moved.liveKeys.size)
        val replaced = read(elements(10, 40, 30))
        assertNotEquals(original.elementKeys[1], replaced.elementKeys[1])
        assertEquals(original.liveKeys + replaced.elementKeys[1], moved.liveKeys)
        for (table in listOf(elements(10, 20, 30).copy(isolateId = "isolates/2"), elements(10, 20, 30).copy(viewId = 1))) {
            assertEquals(emptySet(), read(table).liveKeys.intersect(original.liveKeys))
        }
    }

    @Test
    fun `decodeTree rejects ambiguous and incomplete element tables`() {
        val tree = root.copy(children = listOf(root.copy(id = 2))).toJson()
        for (table in listOf(
            elements(1), elements(1, 2, 3), elements(1, 1), elements(0, 2),
            elements(1, 2).copy(isolateId = ""), elements(1, 2).copy(viewId = -1),
            elements(1, 2).copy(retained = listOf(2)), elements(1, 2).copy(retained = listOf(-1)),
        )) {
            assertFailsWith<ProtocolDecodeException> { decodeTree(payload(tree, disabled, table)) {} }
        }
    }

    @Test
    fun `channel decoding preserves every nested node field before coordinate conversion`() {
        val node = JsonCodec.parse(
            """
            {
              "id":2, "className":"flutter.Text", "simpleName":"Text", "origin":"flutter",
              "role":"button", "text":"A", "label":"B", "hint":"C", "value":"D", "testId":"E",
              "bounds":{"x":0.25,"y":2,"width":3,"height":4}, "state":{"enabled":true,"checked":false},
              "visibility":{"kind":"hidden"}, "actions":["click","longClick"],
              "flutter":{"local":true,"platformViewId":0,"noBox":false,"clipRect":{"x":1,"y":2,"width":3,"height":4}},
              "touch":{"blockerIds":[1]}
            }
            """.trimIndent(),
        ) as JsonObject
        val tree = root.toJson().entries + ("children" to JsonArray(listOf(node)))
        val snapshot = decodeTree(payload(JsonObject(tree), disabled, elements(9, 5))) {}
        assertEquals(tree, snapshot.roots.single().toJson().entries)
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
            "ext" to JsonObject(emptyMap()),
            "parentId" to JsonNumber.of(1),
        )
        for ((key, value) in invalidFields) {
            val node = JsonObject(fields + (key to value))
            val json = payload(node, disabled, elements(1))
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
