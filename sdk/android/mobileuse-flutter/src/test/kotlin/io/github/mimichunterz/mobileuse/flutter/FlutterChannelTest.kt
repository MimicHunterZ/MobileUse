package io.github.mimichunterz.mobileuse.flutter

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
        val json = JsonCodec.stringify(JsonArray(listOf(tree.toJson())))
        assertEquals(tree, decodeTree(json).single())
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
            val json = JsonCodec.stringify(JsonArray(listOf(node)))
            assertFailsWith<ProtocolDecodeException>("$key=$value") { decodeTree(json) }
        }
    }

    @Test
    fun `decodeTree rejects malformed, non-array, and incomplete JSON`() {
        assertFailsWith<ProtocolDecodeException> { decodeTree("{not valid json") }
        assertFailsWith<ClassCastException> { decodeTree("{}") }
        assertFailsWith<ProtocolDecodeException> { decodeTree("[{}]") }
    }
}
