package io.github.mimichunterz.mobileuse.flutter

import io.flutter.plugin.common.MethodChannel
import io.github.mimichunterz.mobileuse.core.MobileUseException
import io.github.mimichunterz.mobileuse.core.NodeHandle
import io.github.mimichunterz.mobileuse.core.NodeRegistry
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.EvalExecution
import io.github.mimichunterz.mobileuse.protocol.EvalNode
import io.github.mimichunterz.mobileuse.protocol.EvalObject
import io.github.mimichunterz.mobileuse.protocol.EvalReleaseParams
import io.github.mimichunterz.mobileuse.protocol.EvalReleaseResult
import io.github.mimichunterz.mobileuse.protocol.EvalUnbound
import io.github.mimichunterz.mobileuse.protocol.FlutterCallSite
import io.github.mimichunterz.mobileuse.protocol.FlutterElementTable
import io.github.mimichunterz.mobileuse.protocol.FlutterEvalResolveParams
import io.github.mimichunterz.mobileuse.protocol.FlutterEvalResolveResult
import io.github.mimichunterz.mobileuse.protocol.FlutterLocation
import io.github.mimichunterz.mobileuse.protocol.FlutterNodeInfo
import io.github.mimichunterz.mobileuse.protocol.FlutterSourceSite
import io.github.mimichunterz.mobileuse.protocol.FlutterSourceTable
import io.github.mimichunterz.mobileuse.protocol.LocationUnavailable
import io.github.mimichunterz.mobileuse.protocol.NodeActionKind
import io.github.mimichunterz.mobileuse.protocol.NodeState
import io.github.mimichunterz.mobileuse.protocol.NodeVisibility
import io.github.mimichunterz.mobileuse.protocol.NodeVisibilityBlocked
import io.github.mimichunterz.mobileuse.protocol.NodeVisibilityHidden
import io.github.mimichunterz.mobileuse.protocol.NodeVisibilityOffscreen
import io.github.mimichunterz.mobileuse.protocol.RawNode
import io.github.mimichunterz.mobileuse.protocol.Rect
import io.github.mimichunterz.mobileuse.protocol.TouchGeometry
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.runBlocking

class FlutterChannelTest {
    private val disabled = FlutterSourceTable(emptyList(), emptyList(), emptyList())

    private fun elements(vararg ids: Int) = FlutterElementTable("isolates/1", 0, ids.toList(), emptyList())

    private fun encodeJson(value: Any?): String = when (value) {
        null -> "null"
        is Boolean, is Number -> value.toString()
        is String -> buildString {
            append('"')
            for (ch in value) {
                when (ch) {
                    '"' -> append("\\\"")
                    '\\' -> append("\\\\")
                    else -> append(ch)
                }
            }
            append('"')
        }
        is List<*> -> value.joinToString(",", "[", "]", transform = ::encodeJson)
        is Map<*, *> -> value.entries.joinToString(",", "{", "}") { (k, v) -> "${encodeJson(k.toString())}:${encodeJson(v)}" }
        else -> error("Unsupported test JSON value: $value")
    }

    private fun rectMap(rect: Rect) = mapOf("x" to rect.x, "y" to rect.y, "width" to rect.width, "height" to rect.height)

    private fun visibilityMap(visibility: NodeVisibility): Map<String, Any?> = when (visibility) {
        NodeVisibilityHidden -> mapOf("kind" to "hidden")
        is NodeVisibilityOffscreen -> buildMap {
            put("kind", "offscreen")
            visibility.direction?.let { put("direction", it.wireValue) }
        }
        is NodeVisibilityBlocked -> buildMap {
            put("kind", "blocked")
            put("byId", visibility.byId)
            put("byName", visibility.byName)
            visibility.inferred?.let { put("inferred", it) }
        }
    }

    private fun nodeMap(node: RawNode): Map<String, Any?> = buildMap {
        put("id", node.id)
        put("className", node.className)
        put("simpleName", node.simpleName)
        node.role?.let { put("role", it) }
        node.text?.let { put("text", it) }
        node.label?.let { put("label", it) }
        node.hint?.let { put("hint", it) }
        node.value?.let { put("value", it) }
        node.testId?.let { put("testId", it) }
        put("bounds", rectMap(node.bounds))
        put("state", buildMap {
            put("enabled", node.state.enabled)
            node.state.checked?.let { put("checked", it) }
            node.state.selected?.let { put("selected", it) }
            node.state.focused?.let { put("focused", it) }
            node.state.scrollable?.let { put("scrollable", it) }
        })
        node.visibility?.let { put("visibility", visibilityMap(it)) }
        put("actions", node.actions.map { it.wireValue })
        put("origin", node.origin)
        node.flutter?.let { f ->
            put("flutter", buildMap {
                f.local?.let { put("local", it) }
                f.platformViewId?.let { put("platformViewId", it) }
                f.noBox?.let { put("noBox", it) }
                f.clipRect?.let { put("clipRect", rectMap(it)) }
            })
        }
        node.touch?.let { t ->
            put("touch", buildMap {
                t.clip?.let { put("clip", rectMap(it)) }
                t.blockerIds?.let { put("blockerIds", it) }
                t.clipsChildren?.let { put("clipsChildren", it) }
            })
        }
        node.children?.let { put("children", it.map(::nodeMap)) }
    }

    private fun payload(node: Map<String, Any?>, sources: FlutterSourceTable, elements: FlutterElementTable) = encodeJson(
        mapOf(
            "nodes" to listOf(node),
            "sources" to mapOf(
                "files" to sources.files,
                "sites" to sources.sites.map {
                    mapOf("fileIndex" to it.fileIndex, "line" to it.line, "column" to it.column, "call" to it.call, "local" to it.local)
                },
                "byNode" to sources.byNode,
            ),
            "elements" to mapOf(
                "isolateId" to elements.isolateId,
                "viewId" to elements.viewId,
                "byNode" to elements.byNode,
                "retained" to elements.retained,
            ),
        ),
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
        val json = payload(nodeMap(tree), disabled, elements(9, 5, 1))
        val snapshot = decodeTree(json) {}
        assertEquals(tree, snapshot.roots.single())
        assertEquals(LocationUnavailable("Flutter widget creation tracking is disabled"), snapshot.sources.locate(1) {})
    }

    @Test
    fun `decoding indexes each nested node once and rejects out of order ids without source tracking`() {
        val nested = root.copy(id = 3, simpleName = "Nested")
        val branch = root.copy(id = 2, children = listOf(nested))
        val sibling = root.copy(id = 4, simpleName = "Sibling")
        val tree = root.copy(children = listOf(branch, sibling))
        val ids = elements(22, 33, 44, 11)
        val snapshot = decodeTree(payload(nodeMap(tree), disabled, ids)) {}
        assertEquals(listOf(tree, branch, nested, sibling), snapshot.preorder)
        val outOfOrder = tree.copy(children = listOf(branch.copy(children = listOf(sibling)), nested))
        assertFailsWith<FlutterDecodeException> { decodeTree(payload(nodeMap(outOfOrder), disabled, ids)) {} }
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
        val snapshot = decodeTree(payload(nodeMap(tree), table, elements)) {}
        assertEquals(
            FlutterLocation(listOf(
                FlutterCallSite("framework.dart", 20, 9, "InkWell", false, 0),
                FlutterCallSite("app.dart", 15, 8, "Card", true, 2),
                FlutterCallSite("app.dart", 15, 8, "Card", true, 3),
            )),
            snapshot.sources.locate(4) {},
        )
        for (ids in listOf(listOf(1), listOf(1, 2, 3, 4), listOf(1, -1, 0, 0))) {
            assertFailsWith<FlutterDecodeException> { decodeTree(payload(nodeMap(tree), table.copy(byNode = ids), elements)) {} }
        }
    }

    @Test
    fun `element keys follow identities across reorder and separate isolates and views`() {
        val tree = nodeMap(root.copy(children = listOf(root.copy(id = 2), root.copy(id = 3))))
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
        val tree = nodeMap(root.copy(children = listOf(root.copy(id = 2))))
        for (table in listOf(
            elements(1), elements(1, 2, 3), elements(1, 1), elements(0, 2),
            elements(1, 2).copy(isolateId = ""), elements(1, 2).copy(viewId = -1),
            elements(1, 2).copy(retained = listOf(2)), elements(1, 2).copy(retained = listOf(-1)),
        )) {
            assertFailsWith<FlutterDecodeException> { decodeTree(payload(tree, disabled, table)) {} }
        }
    }

    @Test
    fun `channel decoding preserves every nested node field before coordinate conversion`() {
        val childJson = """
            {
              "id":2, "className":"flutter.Text", "simpleName":"Text", "origin":"flutter",
              "role":"button", "text":"A", "label":"B", "hint":"C", "value":"D", "testId":"E",
              "bounds":{"x":0.25,"y":2,"width":3,"height":4}, "state":{"enabled":true,"checked":false},
              "visibility":{"kind":"hidden"}, "actions":["click","longClick"],
              "flutter":{"local":true,"platformViewId":0,"noBox":false,"clipRect":{"x":1,"y":2,"width":3,"height":4}},
              "touch":{"blockerIds":[1]}
            }
        """.trimIndent()
        val rootJson = encodeJson(nodeMap(root)).dropLast(1) + ""","children":[$childJson]}"""
        val json = """{"nodes":[$rootJson],"sources":{"files":[],"sites":[],"byNode":[]},"elements":{"isolateId":"isolates/1","viewId":0,"byNode":[9,5],"retained":[]}}"""
        assertFailsWith<FlutterDecodeException> {
            decodeTree(json.replace("\"noBox\"", "\"no_box\"")) {}
        }
        val snapshot = decodeTree(json) {}
        val expected = root.copy(
            children = listOf(
                RawNode(
                    id = 2,
                    className = "flutter.Text",
                    simpleName = "Text",
                    role = "button",
                    text = "A",
                    label = "B",
                    hint = "C",
                    value = "D",
                    testId = "E",
                    bounds = Rect(0.25, 2.0, 3.0, 4.0),
                    state = NodeState(enabled = true, checked = false),
                    visibility = NodeVisibilityHidden,
                    actions = listOf(NodeActionKind.CLICK, NodeActionKind.LONG_CLICK),
                    origin = "flutter",
                    flutter = FlutterNodeInfo(
                        local = true,
                        platformViewId = 0,
                        noBox = false,
                        clipRect = Rect(1.0, 2.0, 3.0, 4.0),
                    ),
                    touch = TouchGeometry(blockerIds = listOf(1)),
                ),
            ),
        )
        assertEquals(expected, snapshot.roots.single())
    }

    @Test
    fun `decodeTree rejects invalid field types and visibility variants`() {
        val fields = nodeMap(root)
        val invalidFields = listOf(
            "id" to 1.9,
            "visibility" to (visibilityMap(NodeVisibilityBlocked(2, "Overlay")) + ("byId" to 2.5)),
            "visibility" to mapOf("kind" to "offscreen", "direction" to "diagonal"),
            "state" to mapOf("enabled" to true, "focused" to 1),
            "text" to false,
            "ext" to emptyMap<String, Any?>(),
            "parentId" to 1,
        )
        for ((key, value) in invalidFields) {
            val node = fields + (key to value)
            val json = payload(node, disabled, elements(1))
            assertFailsWith<FlutterDecodeException>("$key=$value") { decodeTree(json) {} }
        }
    }

    @Test
    fun `decodeTree rejects malformed, non-array, and incomplete JSON`() {
        assertFailsWith<FlutterDecodeException> { decodeTree("{not valid json") {} }
        assertFailsWith<FlutterDecodeException> { decodeTree("{}") {} }
        assertFailsWith<FlutterDecodeException> { decodeTree("[{}]") {} }
    }

    @Test
    fun `eval bridge payload encodes and decodes resolve and release contracts`() {
        val unbound = FlutterEvalResolveParams(target = EvalUnbound, session = 3)
        assertEquals(
            """{"target":{"kind":"unbound"},"session":3}""",
            FlutterEvalCall.resolve(unbound).payload,
        )
        val node = FlutterEvalResolveParams(target = EvalNode(localId = 7), session = 4, pinTtlMs = 35_000)
        assertEquals(
            """{"target":{"kind":"node","localId":7},"session":4,"pinTtlMs":35000}""",
            FlutterEvalCall.resolve(node).payload,
        )
        val obj = FlutterEvalResolveParams(
            target = EvalObject(handle = "obj_0123456789abcdef0123456789abcdef"),
            session = 5,
        )
        assertEquals(
            """{"target":{"kind":"object","handle":"obj_0123456789abcdef0123456789abcdef"},"session":5}""",
            FlutterEvalCall.resolve(obj).payload,
        )
        assertFailsWith<FlutterDecodeException> {
            FlutterEvalCall.resolve(unbound).decode("""{"vmServiceUri":"ws://127.0.0.1:8181/a=/ws","isolateId":"isolates/1"}""")
        }
        assertEquals(
            FlutterEvalResolveResult(vmServiceUri = "ws://127.0.0.1:8181/a=/ws", isolateId = "isolates/1", pinId = "pin_1"),
            FlutterEvalCall.resolve(unbound).decode("""{"vmServiceUri":"ws://127.0.0.1:8181/a=/ws","isolateId":"isolates/1","pinId":"pin_1"}"""),
        )
        assertEquals(
            """{"pinId":"pin_1"}""",
            FlutterEvalCall.release(EvalReleaseParams(pinId = "pin_1")).payload,
        )
        assertEquals(
            EvalReleaseResult(released = true),
            FlutterEvalCall.release(EvalReleaseParams(pinId = "pin_1")).decode("""{"released":true}"""),
        )
        assertFailsWith<FlutterDecodeException> {
            FlutterEvalCall.resolve(unbound).decode("""{"vmServiceUri":"ws://127.0.0.1:1/ws","isolateId":"isolates/1","pinId":"pin_1","extra":1}""")
        }
    }

    @Test
    fun `AndroidFlutterEvalService rejects unbound resolve when no Flutter engine is attached`() = runBlocking {
        val service = AndroidFlutterEvalService()
        val error = assertFailsWith<MobileUseException> {
            service.flutterResolve(
                FlutterEvalResolveParams(target = EvalUnbound, session = 1),
                { true },
                { error("Unbound evaluation does not use a node") },
            )
        }
        assertEquals(ErrorCode.NOT_FOUND, error.code)
        assertEquals(EvalExecution.NOT_STARTED, error.data?.execution)
        assertTrue(error.message.contains("--runtime native"))
    }

    @Test
    fun `decodeTree exposes Dart elementIds in preorder matching byNode`() {
        val tree = nodeMap(root.copy(children = listOf(root.copy(id = 2), root.copy(id = 3))))
        val snapshot = decodeTree(payload(tree, disabled, elements(11, 22, 33))) {}
        assertEquals(listOf(11, 22, 33), snapshot.elementIds)
    }

    @Test
    fun `AndroidFlutterEvalService resolves node elementId on owning engine and disambiguates multiple engines`() = runBlocking {
        class InMemoryChannel(
            val isolateId: String,
            override val ready: Boolean = true,
            val objects: Set<String> = emptySet(),
        ) : FlutterEvalChannel {
            val receivedPayloads = mutableListOf<Pair<String, String>>()
            override fun invoke(call: FlutterEvalCall<*>, result: MethodChannel.Result?) {
                requireNotNull(result)
                val method = call.method
                val payload = call.payload
                receivedPayloads.add(method to payload)
                when (method) {
                    "evalResolve" -> {
                        if (payload.contains("\"kind\":\"object\"")) {
                            val hit = objects.any { payload.contains(it) }
                            if (!hit) {
                                result.error("STALE_REF", "Object not in $isolateId", null)
                                return
                            }
                            result.success("""{"vmServiceUri":"ws://127.0.0.1:8181/a=/ws","isolateId":"$isolateId","pinId":"pin_obj"}""")
                        } else if (payload.contains("\"kind\":\"node\"")) {
                            result.success("""{"vmServiceUri":"ws://127.0.0.1:8181/a=/ws","isolateId":"$isolateId","pinId":"pin_node"}""")
                        } else {
                            result.success("""{"vmServiceUri":"ws://127.0.0.1:8181/a=/ws","isolateId":"$isolateId","pinId":"pin_unbound"}""")
                        }
                    }
                    "evalRelease" -> result.success("""{"released":true}""")
                    else -> result.notImplemented()
                }
            }
        }

        class FakeFlutterHandle(
            override val elementId: Int,
            var alive: Boolean,
            private val channel: FlutterEvalChannel,
        ) : FlutterEvalTarget {
            override val target: Any? get() = if (alive) channel else null
            override fun isAlive(): Boolean = alive
            override fun resolveChannel(): FlutterEvalChannel? = if (alive) channel else null
        }

        class NativeNodeHandle : NodeHandle {
            override val target: Any = Any()
            override fun isAlive(): Boolean = true
        }

        val engineA = InMemoryChannel("isolates/101")
        val engineB = InMemoryChannel("isolates/202", objects = setOf("obj_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"))
        val service = AndroidFlutterEvalService(
            activeChannels = { listOf(engineA, engineB) },
            runOnMain = { block -> block() },
        )

        val host = Any()
        val liveHandle = FakeFlutterHandle(elementId = 77, alive = true, channel = engineB)
        val deadHandle = FakeFlutterHandle(elementId = 88, alive = false, channel = engineA)
        val capture = NodeRegistry()
        val nativeId = capture.idFor(host)
        val liveId = capture.idForVirtual("flutter", host, "isolates/202:0:77", liveHandle) { NativeNodeHandle() }
        val deadId = capture.idForVirtual("flutter", host, "isolates/101:0:88", deadHandle) { NativeNodeHandle() }
        val bindings = capture.bindings()

        val ambiguous = assertFailsWith<MobileUseException> {
            service.flutterResolve(FlutterEvalResolveParams(target = EvalUnbound, session = 1), { true }, bindings::evalHandle)
        }
        assertEquals(ErrorCode.AMBIGUOUS, ambiguous.code)
        assertEquals(EvalExecution.NOT_STARTED, ambiguous.data?.execution)
        assertTrue(ambiguous.message.contains("isolates/101"))
        assertTrue(ambiguous.message.contains("isolates/202"))

        val nodeResolved = service.flutterResolve(
            FlutterEvalResolveParams(target = EvalNode(localId = liveId), session = 99, pinTtlMs = 35_000),
            { true },
            bindings::evalHandle,
        )
        assertEquals("isolates/202", nodeResolved.isolateId)
        assertEquals("pin_node", nodeResolved.pinId)
        assertEquals(
            "evalResolve" to """{"target":{"kind":"node","localId":77},"session":99,"pinTtlMs":35000}""",
            engineB.receivedPayloads.last(),
        )

        val objResolved = service.flutterResolve(
            FlutterEvalResolveParams(target = EvalObject("obj_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"), session = 2),
            { true },
            { error("Object evaluation does not use a node") },
        )
        assertEquals("isolates/202", objResolved.isolateId)
        assertEquals("pin_obj", objResolved.pinId)

        val released = service.flutterRelease(EvalReleaseParams(pinId = "pin_\\\"1"), { true })
        assertTrue(released.released)
        assertEquals("evalRelease" to """{"pinId":"pin_\\\"1"}""", engineA.receivedPayloads.last())

        val deadError = assertFailsWith<MobileUseException> {
            service.flutterResolve(FlutterEvalResolveParams(target = EvalNode(localId = deadId), session = 2), { true }, bindings::evalHandle)
        }
        assertEquals(ErrorCode.STALE_REF, deadError.code)
        assertEquals(EvalExecution.NOT_STARTED, deadError.data?.execution)

        val unknownError = assertFailsWith<MobileUseException> {
            service.flutterResolve(FlutterEvalResolveParams(target = EvalNode(localId = 9999), session = 2), { true }, bindings::evalHandle)
        }
        assertEquals(ErrorCode.STALE_REF, unknownError.code)
        assertEquals(EvalExecution.NOT_STARTED, unknownError.data?.execution)

        val nativeError = assertFailsWith<MobileUseException> {
            service.flutterResolve(FlutterEvalResolveParams(target = EvalNode(localId = nativeId), session = 2), { true }, bindings::evalHandle)
        }
        assertEquals(ErrorCode.INVALID_ARGS, nativeError.code)
        assertEquals(EvalExecution.NOT_STARTED, nativeError.data?.execution)
    }

    @Test
    fun `sendEval maps decode failures to PROTOCOL_MISMATCH for resolve and release`() = runBlocking {
        val malformedChannel = object : FlutterEvalChannel {
            override val ready: Boolean = true
            override fun invoke(call: FlutterEvalCall<*>, result: MethodChannel.Result?) {
                requireNotNull(result).success("""{"unexpected":true}""")
            }
        }

        val service = AndroidFlutterEvalService(
            activeChannels = { listOf(malformedChannel) },
            runOnMain = { it() },
        )
        val resolveError = assertFailsWith<MobileUseException> {
            service.flutterResolve(FlutterEvalResolveParams(EvalUnbound, 1), { true }) { error("Unexpected node lookup") }
        }
        assertEquals(ErrorCode.PROTOCOL_MISMATCH, resolveError.code)
        assertEquals(EvalExecution.NOT_STARTED, resolveError.data?.execution)

        val releaseError = assertFailsWith<MobileUseException> {
            service.flutterRelease(EvalReleaseParams(pinId = "pin_1")) { true }
        }
        assertEquals(ErrorCode.PROTOCOL_MISMATCH, releaseError.code)
        assertEquals(EvalExecution.NOT_STARTED, releaseError.data?.execution)
    }

    @Test
    fun `a temporary Flutter detachment requires a fresh mount while a replaced engine invalidates the reference`() {
        val mount = FlutterMount()
        val original = mount.generation
        assertNull(mount.errorSince(original, attached = true, engineChanged = false))
        assertEquals(ErrorCode.NOT_HITTABLE, mount.errorSince(original, attached = false, engineChanged = false))

        mount.onFlutterEngineDetachedFromFlutterView()
        assertEquals(ErrorCode.NOT_HITTABLE, mount.errorSince(original, attached = true, engineChanged = false))
        assertEquals(ErrorCode.STALE_REF, mount.errorSince(original, attached = true, engineChanged = true))
        assertNull(mount.errorSince(mount.generation, attached = true, engineChanged = false))
    }

    @Test
    fun `resolveNode resolves channel and invokes method in a single main-thread dispatch`() = runBlocking {
        var mainDispatches = 0
        var insideMainDispatch = false
        var invokedInsideMainDispatch = false

        val channel = object : FlutterEvalChannel {
            override val ready: Boolean = true
            override fun invoke(call: FlutterEvalCall<*>, result: MethodChannel.Result?) {
                invokedInsideMainDispatch = insideMainDispatch
                assertEquals("evalResolve", call.method)
                assertEquals("""{"target":{"kind":"node","localId":42},"session":7}""", call.payload)
                requireNotNull(result).success("""{"vmServiceUri":"ws://127.0.0.1:8181/a=/ws","isolateId":"isolates/1","pinId":"pin_single"}""")
            }
        }
        val handle = object : FlutterEvalTarget {
            override val elementId: Int = 42
            override val target: Any = channel
            override fun isAlive(): Boolean = true
            override fun resolveChannel(): FlutterEvalChannel? {
                assertTrue(insideMainDispatch)
                return channel
            }
        }
        val host = Any()
        val capture = NodeRegistry()
        val nodeId = capture.idForVirtual("flutter", host, "isolates/1:0:42", handle) {
            object : NodeHandle {
                override val target: Any = host
                override fun isAlive(): Boolean = true
            }
        }
        val service = AndroidFlutterEvalService(
            activeChannels = { listOf(channel) },
            runOnMain = { block ->
                mainDispatches++
                insideMainDispatch = true
                try {
                    block()
                } finally {
                    insideMainDispatch = false
                }
            },
        )
        val result = service.flutterResolve(
            FlutterEvalResolveParams(target = EvalNode(localId = nodeId), session = 7),
            { true },
            capture.bindings()::evalHandle,
        )
        assertEquals("pin_single", result.pinId)
        assertEquals(1, mainDispatches)
        assertTrue(invokedInsideMainDispatch)
    }

    @Test
    fun `object handles are stale and release returns false when no engine is attached`() = runBlocking {
        val service = AndroidFlutterEvalService()
        val target = EvalObject("obj_0123456789abcdef0123456789abcdef")
        val error = assertFailsWith<MobileUseException> {
            service.flutterResolve(FlutterEvalResolveParams(target, 1), { true }) { error("Unexpected node lookup") }
        }
        assertEquals(ErrorCode.STALE_REF, error.code)
        assertEquals(EvalExecution.NOT_STARTED, error.data?.execution)
        assertTrue("--runtime native" !in error.message)
        assertEquals(
            EvalReleaseResult(released = false),
            service.flutterRelease(EvalReleaseParams(pinId = "pin_1")) { true },
        )
    }

    @Test
    fun `object resolution reports an attached engine whose channel is not ready`() = runBlocking {
        val channel = object : FlutterEvalChannel {
            override val ready = false
            override fun invoke(call: FlutterEvalCall<*>, result: MethodChannel.Result?) = error("Channel is not ready")
        }
        val service = AndroidFlutterEvalService(
            activeChannels = { listOf(channel) },
            runOnMain = { it() },
        )
        val target = EvalObject("obj_0123456789abcdef0123456789abcdef")
        val error = assertFailsWith<MobileUseException> {
            service.flutterResolve(FlutterEvalResolveParams(target, 1), { true }) { error("Unexpected node lookup") }
        }
        assertEquals(ErrorCode.NOT_FOUND, error.code)
        assertEquals(EvalExecution.NOT_STARTED, error.data?.execution)
        assertTrue("not ready" in error.message)
    }
}
