package io.github.mimichunterz.mobileuse.flutter

import io.github.mimichunterz.mobileuse.protocol.JsonArray
import io.github.mimichunterz.mobileuse.protocol.JsonBool
import io.github.mimichunterz.mobileuse.protocol.JsonCodec
import io.github.mimichunterz.mobileuse.protocol.JsonNumber
import io.github.mimichunterz.mobileuse.protocol.JsonObject
import io.github.mimichunterz.mobileuse.protocol.NodeActionKind
import io.github.mimichunterz.mobileuse.protocol.NodeState
import io.github.mimichunterz.mobileuse.protocol.NodeVisibilityBlocked
import io.github.mimichunterz.mobileuse.protocol.NodeVisibilityHidden
import io.github.mimichunterz.mobileuse.protocol.NodeVisibilityOffscreen
import io.github.mimichunterz.mobileuse.protocol.OffscreenDirection
import io.github.mimichunterz.mobileuse.protocol.ProtocolDecodeException
import io.github.mimichunterz.mobileuse.protocol.RawNode
import io.github.mimichunterz.mobileuse.protocol.Rect
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class FlutterChannelTest {
    private fun loadFixture(): JsonObject {
        val file = File(requireNotNull(System.getProperty("mobileuse.flutterSnapshotFixture")))
        return JsonCodec.asObject(JsonCodec.parse(file.readText()), "fixture")
    }

    private fun assertSnapshotReferences(roots: List<RawNode>) {
        val nodes = mutableMapOf<Int, RawNode>()
        val pending = ArrayDeque(roots)
        while (pending.isNotEmpty()) {
            val node = pending.removeFirst()
            assertTrue(node.id > 0, "Invalid node id ${node.id}")
            assertNull(nodes.put(node.id, node), "Duplicate node @${node.id}")
            pending.addAll(node.children.orEmpty())
        }
        for (node in nodes.values) {
            val blocked = node.visibility as? NodeVisibilityBlocked ?: continue
            val blocker = assertNotNull(nodes[blocked.byId], "@${node.id}: missing blocker @${blocked.byId}")
            assertEquals(blocker.simpleName, blocked.byName, "@${node.id}: blocker @${blocked.byId}")
        }
    }

    @Test
    fun `decodeTree decodes shared Flutter snapshot fixture into RawNode hierarchy`() {
        val roots = decodeTree(JsonCodec.stringify(loadFixture().require("nested", "fixture")))
        assertSnapshotReferences(roots)
        assertEquals(1, roots.size)

        val root = roots.single()
        assertEquals(1, root.id)
        assertEquals("flutter.Column", root.className)
        assertEquals("Column", root.simpleName)
        assertEquals("group", root.role)
        assertEquals("flutter", root.origin)
        assertEquals(Rect(0.0, 0.0, 1080.0, 1920.0), root.bounds)
        assertEquals(NodeState(enabled = true), root.state)
        assertEquals(emptyList(), root.actions)
        assertEquals(JsonBool(true), root.ext?.get("local"))

        val children = root.children.orEmpty()
        assertEquals(8, children.size)

        // 0: Text
        val textNode = children[0]
        assertEquals(2, textNode.id)
        assertEquals("flutter.Text", textNode.className)
        assertEquals("Text", textNode.simpleName)
        assertEquals("Welcome to MobileUse", textNode.text)
        assertEquals(Rect(48.0, 120.0, 984.0, 64.0), textNode.bounds)
        assertEquals(NodeState(enabled = true), textNode.state)
        assertEquals(emptyList(), textNode.actions)
        assertNull(textNode.visibility)
        assertEquals(emptyList(), textNode.children)

        // 1: editable TextField
        val textField = children[1]
        assertEquals(3, textField.id)
        assertEquals("flutter.TextField", textField.className)
        assertEquals("TextField", textField.simpleName)
        assertEquals("email_input", textField.testId)
        assertEquals("alice@example.com", textField.value)
        assertEquals("Enter email", textField.hint)
        assertEquals(Rect(48.0, 216.0, 984.0, 144.0), textField.bounds)
        assertEquals(NodeState(enabled = true, focused = false), textField.state)
        assertEquals(listOf(NodeActionKind.CLICK, NodeActionKind.SET_TEXT), textField.actions)

        // 2: disabled ElevatedButton
        val disabledButton = children[2]
        assertEquals(4, disabledButton.id)
        assertEquals("ElevatedButton", disabledButton.simpleName)
        assertEquals("Submit", disabledButton.label)
        assertEquals(NodeState(enabled = false), disabledButton.state)
        assertEquals(emptyList(), disabledButton.actions)

        // 3: Offstage (hidden)
        val offstage = children[3]
        assertEquals(5, offstage.id)
        assertEquals("Offstage", offstage.simpleName)
        assertIs<NodeVisibilityHidden>(offstage.visibility)

        // 4: ListView with offscreen child
        val listView = children[4]
        assertEquals(6, listView.id)
        assertEquals("ListView", listView.simpleName)
        assertEquals(NodeState(enabled = true, scrollable = true), listView.state)
        assertEquals(listOf(NodeActionKind.SCROLL), listView.actions)
        val listChildren = listView.children.orEmpty()
        assertEquals(1, listChildren.size)
        val offscreenItem = listChildren.single()
        assertEquals(7, offscreenItem.id)
        assertEquals("Item 20", offscreenItem.text)
        val offscreen = assertIs<NodeVisibilityOffscreen>(offscreenItem.visibility)
        assertEquals(OffscreenDirection.BELOW, offscreen.direction)

        // 5 & 6: blocked ElevatedButton + AbsorbPointer
        val blockedButton = children[5]
        assertEquals(8, blockedButton.id)
        assertEquals("Covered Action", blockedButton.label)
        assertEquals(listOf(NodeActionKind.CLICK), blockedButton.actions)
        val blocked = assertIs<NodeVisibilityBlocked>(blockedButton.visibility)
        assertEquals(9, blocked.byId)
        assertEquals("AbsorbPointer", blocked.byName)
        assertEquals(true, blocked.inferred)

        val absorber = children[6]
        assertEquals(9, absorber.id)
        assertEquals("AbsorbPointer", absorber.simpleName)

        // 7: AndroidView platform view with ext.local, ext.platformViewId, ext.clipRect
        val platformView = children[7]
        assertEquals(10, platformView.id)
        assertEquals("AndroidView", platformView.simpleName)
        val ext = assertNotNull(platformView.ext)
        assertEquals(JsonBool(true), ext["local"])
        assertEquals(42, (ext["platformViewId"] as? JsonNumber)?.toInt())
        val clipRect = Rect.fromJson(assertIs<JsonObject>(ext["clipRect"]))
        assertEquals(Rect(0.0, 0.0, 1080.0, 1920.0), clipRect)
    }

    @Test
    fun `decodeTree rejects invalid fields in shared Flutter nodes`() {
        val fixture = loadFixture()
        val rows = JsonCodec.asArray(fixture.require("flat", "fixture"), "flat")
        val root = JsonCodec.asObject(rows.items.first(), "root")
        val overrides = JsonCodec.asArray(fixture.require("invalidNodeOverrides", "fixture"), "invalidNodeOverrides")
        for (fields in overrides.items) {
            val node = JsonObject(root.entries + JsonCodec.asObject(fields, "fields").entries)
            val json = JsonCodec.stringify(JsonArray(listOf(node)))
            assertFailsWith<ProtocolDecodeException>("$fields") { decodeTree(json) }
        }
    }

    @Test
    fun `decodeTree rejects malformed, non-array, and incomplete JSON`() {
        assertFailsWith<ProtocolDecodeException> {
            decodeTree("{not valid json")
        }
        assertFailsWith<ClassCastException> {
            decodeTree("""{"id":1}""")
        }
        assertFailsWith<ProtocolDecodeException> {
            decodeTree("""[{"id":1}]""")
        }
    }
}
