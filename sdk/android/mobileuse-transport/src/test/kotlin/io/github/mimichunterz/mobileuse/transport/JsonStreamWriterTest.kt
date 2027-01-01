package io.github.mimichunterz.mobileuse.transport

import io.github.mimichunterz.mobileuse.protocol.ActionParams
import io.github.mimichunterz.mobileuse.protocol.DragActionParams
import io.github.mimichunterz.mobileuse.protocol.DragAxis
import io.github.mimichunterz.mobileuse.protocol.ExtValue
import io.github.mimichunterz.mobileuse.protocol.HitPath
import io.github.mimichunterz.mobileuse.protocol.HitPathM
import io.github.mimichunterz.mobileuse.protocol.HostExtensions
import io.github.mimichunterz.mobileuse.protocol.IosNodeInfo
import io.github.mimichunterz.mobileuse.protocol.NodeActionKind
import io.github.mimichunterz.mobileuse.protocol.NodeState
import io.github.mimichunterz.mobileuse.protocol.NodeVisibilityBlocked
import io.github.mimichunterz.mobileuse.protocol.NodeVisibilityHidden
import io.github.mimichunterz.mobileuse.protocol.NodeVisibilityOffscreen
import io.github.mimichunterz.mobileuse.protocol.OffscreenDirection
import io.github.mimichunterz.mobileuse.protocol.PageNode
import io.github.mimichunterz.mobileuse.protocol.Point
import io.github.mimichunterz.mobileuse.protocol.RawNode
import io.github.mimichunterz.mobileuse.protocol.Rect
import io.github.mimichunterz.mobileuse.protocol.ScreenInfo
import io.github.mimichunterz.mobileuse.protocol.ScreenUnit
import io.github.mimichunterz.mobileuse.protocol.SwipeActionParams
import io.github.mimichunterz.mobileuse.protocol.TouchGeometry
import io.github.mimichunterz.mobileuse.protocol.UiGetTreeResult
import java.nio.charset.StandardCharsets
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class JsonStreamWriterTest {
    @Test
    fun `signed decimals stay intact across buffer growth`() {
        val powers = generateSequence(1L) { if (it <= Long.MAX_VALUE / 10) it * 10 else null }
        val values = buildList {
            add(Long.MIN_VALUE)
            for (power in powers) {
                for (value in power - 1..power + 1) {
                    add(-value)
                    add(value)
                }
            }
            add(Long.MAX_VALUE)
        }
        val writer = JsonStreamWriter(1, null)
        writer.array(values, writer::long)
        assertEquals(values.joinToString(",", "[", "]"), writer.toByteArray().decodeToString())
    }

    @Test
    fun `cancellation checks precede each sibling and each array close`() {
        val tree = UiGetTreeResult(
            screen = ScreenInfo(width = 100, height = 100, unit = ScreenUnit.PX, scale = 1.0, rotation = 0),
            roots = emptyList(),
            pages = listOf(
                PageNode(
                    id = 1,
                    className = "A",
                    simpleName = "A",
                    children = listOf(
                        PageNode(id = 2, className = "B", simpleName = "B", children = emptyList()),
                    ),
                ),
                PageNode(id = 3, className = "C", simpleName = "C"),
            ),
        )
        val visits = mutableListOf<Char>()
        lateinit var writer: JsonStreamWriter
        writer = JsonStreamWriter(1) { visits.add(writer.toByteArray().last().toInt().toChar()) }
        GeneratedWireCodec.writeUiGetTreeResult(tree, writer)
        assertEquals(listOf('[', '[', '[', '[', '}', '}', '}'), visits)
        val result = JsonCodec.parse(writer.toByteArray().decodeToString())
        assertEquals(tree, GeneratedWireCodec.decodeUiGetTreeResult(result))
    }

    @Test
    fun `required literal after an omitted or present first member`() {
        for (label in listOf(null, "a{")) {
            val writer = JsonStreamWriter(1, null)
            writer.byte(0x7B)
            writer.optional("\"label\":", label) { writer.string(it) }
            writer.key("\"kind\":")
            writer.string("示例")
            writer.raw(",\"count\":")
            writer.int(0)
            writer.byte(0x7D)
            val expected = if (label == null) """{"kind":"示例","count":0}""" else """{"label":"a{","kind":"示例","count":0}"""
            assertEquals(expected, writer.toByteArray().decodeToString())
        }
    }

    @Test
    fun `sparse object separators follow emitted values including empty nested objects`() {
        for (mask in 0..7) {
            val info = IosNodeInfo(
                sceneId = "{".takeIf { mask and 1 != 0 },
                stackIndex = 0.takeIf { mask and 2 != 0 },
                placeholder = false.takeIf { mask and 4 != 0 },
            )
            val writer = JsonStreamWriter(1, null)
            GeneratedWireCodec.writeIosNodeInfo(info, writer)
            val text = writer.toByteArray().decodeToString()
            assertEquals(JsonCodec.stringify(GeneratedWireCodec.encodeIosNodeInfo(info)), text)
            assertEquals(info, GeneratedWireCodec.decodeIosNodeInfo(JsonCodec.parse(text)))
        }
        val params = ActionParams(drag = DragActionParams(), swipe = SwipeActionParams())
        val writer = JsonStreamWriter(1, null)
        GeneratedWireCodec.writeActionParams(params, writer)
        assertEquals("""{"drag":{},"swipe":{}}""", writer.toByteArray().decodeToString())
    }

    @Test
    fun `stream fields and RPC messages keep their own lone surrogate encoding`() {
        val objectValue = JsonObject(mapOf("\uD800🚀" to JsonArray(listOf(JsonString("é\uDC00")))))
        val writer = JsonStreamWriter(64, null)
        writer.jsonValue(objectValue)
        assertEquals("""{"?🚀":["é?"]}""", writer.toByteArray().decodeToString())

        val message = RpcSuccessResponse("surrogate", objectValue)
        val bytes = GeneratedWireCodec.encodeMessage(message)
        assertEquals("""{"id":"surrogate","result":{"\ud800🚀":["é\udc00"]}}""", bytes.decodeToString())
        assertEquals(message, GeneratedWireCodec.decodeMessage(bytes))
    }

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
            ext = HostExtensions.build {
                put("touch", "host")
                putNull("nullVal")
                put("boolVal", true)
                put("intVal", -42L)
                put("doubleVal", 3.14)
                put("strVal", "hi")
                putArray("arrVal", listOf(ExtValue.Int(1), ExtValue.String("a")))
                putObject("objVal") {
                    put("nested", false)
                }
            },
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

        val bytes = GeneratedWireCodec.encodeRpcSuccessResponse(
            id = "req-\"1\"",
            result = tree,
            capacity = 65536,
            checkCancelled = null,
        )
        val parsed = GeneratedWireCodec.decodeRpcSuccessResponse(JsonCodec.parse(String(bytes, StandardCharsets.UTF_8)))
        assertEquals("req-\"1\"", parsed.id)
        val decoded = GeneratedWireCodec.decodeUiGetTreeResult(parsed.result)
        assertEquals(tree, decoded)
    }

    @Test
    fun `encodes deeply nested tree iteratively without stack overflow and honors cancellation`() {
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

        val bytes = GeneratedWireCodec.encodeRpcSuccessResponse(
            id = "deep-1",
            result = tree,
            capacity = 65536,
            checkCancelled = null,
        )
        val json = String(bytes, StandardCharsets.UTF_8)
        assertTrue(json.startsWith("{\"id\":\"deep-1\",\"result\":{\"screen\":"))
        assertTrue(json.contains("\"id\":$depth"))
        assertTrue(json.contains("\"id\":${depth * 2}"))

        val visited = AtomicInteger(0)
        assertFailsWith<IllegalStateException> {
            GeneratedWireCodec.encodeRpcSuccessResponse(
                id = "cancel-1",
                result = tree,
                capacity = 65536,
                checkCancelled = {
                    if (visited.incrementAndGet() == 10) throw IllegalStateException("cancelled")
                },
            )
        }
        assertEquals(10, visited.get())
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
            ext = HostExtensions.build {
                put("minLong", Long.MIN_VALUE)
                put("maxLong", Long.MAX_VALUE)
            },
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
        val bytes = GeneratedWireCodec.encodeRpcSuccessResponse(
            id = "edge-1",
            result = tree,
            capacity = 65536,
            checkCancelled = null,
        )
        val json = String(bytes, StandardCharsets.UTF_8)
        assertTrue(!json.contains("-0"))
        val parsed = GeneratedWireCodec.decodeRpcSuccessResponse(JsonCodec.parse(json))
        val expected = tree.copy(
            screen = screen.copy(windowOrigin = Point(x = 0.0, y = 0.0)),
            roots = listOf(
                nodeA.copy(children = listOf(a1.copy(bounds = Rect(x = 0.0, y = 0.0, width = 1.0, height = 1.0)), a2)),
                nodeB,
                nodeC,
            ),
        )
        assertEquals(expected, GeneratedWireCodec.decodeUiGetTreeResult(parsed.result))

        val emptyTree = UiGetTreeResult(screen = screen.copy(windowOrigin = Point(x = 0.0, y = 0.0)), roots = emptyList())
        val emptyBytes = GeneratedWireCodec.encodeRpcSuccessResponse(
            id = "empty-1",
            result = emptyTree,
            capacity = 65536,
            checkCancelled = null,
        )
        val emptyParsed = GeneratedWireCodec.decodeRpcSuccessResponse(JsonCodec.parse(String(emptyBytes, StandardCharsets.UTF_8)))
        assertEquals(emptyTree, GeneratedWireCodec.decodeUiGetTreeResult(emptyParsed.result))

        val nanTree = UiGetTreeResult(
            screen = ScreenInfo(width = 1, height = 1, unit = ScreenUnit.PX, scale = Double.NaN, rotation = 0),
            roots = emptyList(),
        )
        assertFailsWith<IllegalArgumentException> {
            GeneratedWireCodec.encodeRpcSuccessResponse(
                id = "nan-1",
                result = nanTree,
                capacity = 65536,
                checkCancelled = null,
            )
        }

        val minWriter = JsonStreamWriter(64, null)
        minWriter.long(Long.MIN_VALUE)
        assertEquals("-9223372036854775808", String(minWriter.toByteArray(), StandardCharsets.UTF_8))

        val maxWriter = JsonStreamWriter(64, null)
        maxWriter.long(Long.MAX_VALUE)
        assertEquals("9223372036854775807", String(maxWriter.toByteArray(), StandardCharsets.UTF_8))
    }
}
