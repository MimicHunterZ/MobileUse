package io.github.mimichunterz.mobileuse.protocol

import java.nio.charset.StandardCharsets
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class JsonStreamWriterTest {
    @Test
    fun `full fields round-trip matches JsonCodec serialization`() {
        val screen = ScreenInfo(
            width = 1080,
            height = 2400,
            unit = ScreenUnit.PX,
            scale = 3.5,
            rotation = 90,
            windowOrigin = Point(x = -12.5, y = 0.0),
            hasWindowFocus = true,
        )
        val hiddenNode = RawNode(
            id = 1,
            className = "com.example.Hidden",
            simpleName = "Hidden",
            bounds = Rect(x = 0.0, y = 0.0, width = 10.0, height = 10.0),
            state = NodeState(enabled = false, checked = true, selected = false, focused = true, scrollable = false),
            visibility = NodeVisibilityHidden,
            actions = emptyList(),
            origin = "view",
        )
        val offscreenNode = RawNode(
            id = 2,
            className = "com.example.Offscreen",
            simpleName = "Offscreen",
            role = "text",
            text = "line1\nline2\t\"quoted\"\\slash中文🚀",
            label = "Label",
            hint = "Hint",
            value = "Val",
            testId = "tid-2",
            bounds = Rect(x = 1.25, y = 2.5, width = 100.0, height = 44.5),
            state = NodeState(enabled = true, checked = false, selected = true, focused = false, scrollable = true),
            visibility = NodeVisibilityOffscreen(direction = OffscreenDirection.BELOW),
            actions = listOf(NodeActionKind.CLICK, NodeActionKind.LONG_CLICK, NodeActionKind.SCROLL),
            origin = "compose",
            source = "ExampleApp",
            touch = TouchGeometry(blockerIds = listOf(3)),
            hitPath = HitPath(Rect(0.0, 0.0, 4.0, 5.0), false, listOf(HitPathM(listOf(1.0, 2.0)))),
            actionParams = ActionParams(drag = DragActionParams(axis = DragAxis.HORIZONTAL)),
            ext = mapOf(
                "touch" to JsonString("host"),
                "nullVal" to JsonNull,
                "boolVal" to JsonBool(true),
                "intVal" to JsonNumber.of(-42L),
                "doubleVal" to JsonNumber.of(3.14),
                "strVal" to JsonString("hi"),
                "arrVal" to JsonArray(listOf(JsonNumber.of(1), JsonString("a"))),
                "objVal" to JsonObject(mapOf("nested" to JsonBool(false))),
            ),
            children = listOf(hiddenNode),
        )
        val blockedNode = RawNode(
            id = 3,
            className = "com.example.Blocked",
            simpleName = "Blocked",
            bounds = Rect(x = 10.0, y = 20.0, width = 30.0, height = 40.0),
            state = NodeState(enabled = true),
            visibility = NodeVisibilityBlocked(byId = 99, byName = "Overlay", inferred = true),
            actions = listOf(NodeActionKind.SET_TEXT),
            origin = "view",
            children = listOf(offscreenNode),
        )
        val page = PageNode(
            id = 100,
            className = "com.example.RootActivity",
            simpleName = "RootActivity",
            rootId = 3,
            children = listOf(
                PageNode(id = 101, className = "com.example.ChildFragment", simpleName = "ChildFragment", rootId = 2),
            ),
        )
        val tree = UiGetTreeResult(
            screen = screen,
            maxLocalId = 101,
            roots = listOf(blockedNode),
            pages = listOf(page),
            truncated = true,
        )

        val bytes = encodeRpcSuccessResponse(id = "req-\"1\"") { writer ->
            tree.writeJson(writer)
        }
        val parsed = RpcSuccessResponse.fromJson(JsonCodec.parse(String(bytes, StandardCharsets.UTF_8)))
        assertEquals("req-\"1\"", parsed.id)
        val decoded = UiGetTreeResult.fromJson(parsed.result)
        assertEquals(tree, decoded)
    }

    @Test
    fun `encodes deeply nested tree iteratively without stack overflow`() {
        val depth = 1500
        val screen = ScreenInfo(width = 1080, height = 2400, unit = ScreenUnit.PX, scale = 3.0, rotation = 0)
        var roots: List<RawNode> = emptyList()
        var pages: List<PageNode> = emptyList()
        for (id in depth downTo 1) {
            roots = listOf(
                RawNode(
                    id = id,
                    className = "com.example.Node",
                    simpleName = "Node",
                    bounds = Rect(x = 0.0, y = 0.0, width = 10.0, height = 10.0),
                    state = NodeState(enabled = true),
                    actions = emptyList(),
                    origin = "compose",
                    children = roots.ifEmpty { null },
                ),
            )
            pages = listOf(
                PageNode(
                    id = depth + id,
                    className = "com.example.Page",
                    simpleName = "Page",
                    rootId = id,
                    children = pages.ifEmpty { null },
                ),
            )
        }
        val tree = UiGetTreeResult(
            screen = screen,
            maxLocalId = depth * 2,
            roots = roots,
            pages = pages,
            truncated = false,
        )

        val bytes = encodeRpcSuccessResponse(id = "deep-1") { writer ->
            tree.writeJson(writer)
        }
        val json = String(bytes, StandardCharsets.UTF_8)
        assertTrue(json.startsWith("{\"id\":\"deep-1\",\"result\":{\"screen\":"))
        assertTrue(json.contains("\"id\":$depth"))
        assertTrue(json.contains("\"id\":${depth * 2}"))
    }

    @Test
    fun `handles multi-sibling trees, empty roots, control chars, and numeric edge cases`() {
        val screen = ScreenInfo(
            width = 1080,
            height = 2400,
            unit = ScreenUnit.PX,
            scale = 3.0,
            rotation = 0,
            windowOrigin = Point(x = -0.0, y = 0.0),
        )
        val controlChars = "\u0000\u0007\b\u000C\u001F"
        val a1 = RawNode(
            id = 11,
            className = "A1",
            simpleName = "A1",
            text = controlChars,
            bounds = Rect(x = -0.0, y = 0.0, width = 1.0, height = 1.0),
            state = NodeState(enabled = true),
            actions = emptyList(),
            origin = "view",
            ext = mapOf("minLong" to JsonNumber.of(Long.MIN_VALUE), "maxLong" to JsonNumber.of(Long.MAX_VALUE)),
        )
        val a2 = RawNode(
            id = 12,
            className = "A2",
            simpleName = "A2",
            bounds = Rect(x = 0.0, y = 0.0, width = 1.0, height = 1.0),
            state = NodeState(enabled = true),
            actions = emptyList(),
            origin = "view",
        )
        val nodeA = RawNode(
            id = 1,
            className = "A",
            simpleName = "A",
            bounds = Rect(x = 0.0, y = 0.0, width = 1.0, height = 1.0),
            state = NodeState(enabled = true),
            actions = emptyList(),
            origin = "view",
            children = listOf(a1, a2),
        )
        val nodeB = RawNode(
            id = 2,
            className = "B",
            simpleName = "B",
            bounds = Rect(x = 0.0, y = 0.0, width = 1.0, height = 1.0),
            state = NodeState(enabled = true),
            actions = emptyList(),
            origin = "view",
            children = emptyList(),
        )
        val nodeC = RawNode(
            id = 3,
            className = "C",
            simpleName = "C",
            bounds = Rect(x = 0.0, y = 0.0, width = 1.0, height = 1.0),
            state = NodeState(enabled = true),
            actions = emptyList(),
            origin = "view",
        )
        val tree = UiGetTreeResult(screen = screen, maxLocalId = 12, roots = listOf(nodeA, nodeB, nodeC))
        val bytes = encodeRpcSuccessResponse(id = "edge-1") { tree.writeJson(it) }
        val json = String(bytes, StandardCharsets.UTF_8)
        assertTrue(!json.contains("-0"))
        val parsed = RpcSuccessResponse.fromJson(JsonCodec.parse(json))
        val expected = tree.copy(
            screen = screen.copy(windowOrigin = Point(x = 0.0, y = 0.0)),
            roots = listOf(
                nodeA.copy(children = listOf(a1.copy(bounds = Rect(x = 0.0, y = 0.0, width = 1.0, height = 1.0)), a2)),
                nodeB,
                nodeC,
            ),
        )
        assertEquals(expected, UiGetTreeResult.fromJson(parsed.result))

        val emptyTree = UiGetTreeResult(screen = screen.copy(windowOrigin = Point(x = 0.0, y = 0.0)), roots = emptyList())
        val emptyBytes = encodeRpcSuccessResponse(id = "empty-1") { emptyTree.writeJson(it) }
        val emptyParsed = RpcSuccessResponse.fromJson(JsonCodec.parse(String(emptyBytes, StandardCharsets.UTF_8)))
        assertEquals(emptyTree, UiGetTreeResult.fromJson(emptyParsed.result))

        val nanTree = UiGetTreeResult(
            screen = ScreenInfo(width = 1, height = 1, unit = ScreenUnit.PX, scale = Double.NaN, rotation = 0),
            roots = emptyList(),
        )
        assertFailsWith<IllegalArgumentException> {
            encodeRpcSuccessResponse(id = "nan-1") { nanTree.writeJson(it) }
        }

        val minWriter = JsonStreamWriter()
        minWriter.long(Long.MIN_VALUE)
        assertEquals("-9223372036854775808", String(minWriter.toByteArray(), StandardCharsets.UTF_8))

        val maxWriter = JsonStreamWriter()
        maxWriter.long(Long.MAX_VALUE)
        assertEquals("9223372036854775807", String(maxWriter.toByteArray(), StandardCharsets.UTF_8))
    }
}
