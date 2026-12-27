package io.github.mimichunterz.mobileuse.transport

import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.EvalData
import io.github.mimichunterz.mobileuse.protocol.EvalHandle
import io.github.mimichunterz.mobileuse.protocol.EvalUnbound
import io.github.mimichunterz.mobileuse.protocol.EvalValue
import io.github.mimichunterz.mobileuse.protocol.EvalValueSummary
import io.github.mimichunterz.mobileuse.protocol.ExtValue
import io.github.mimichunterz.mobileuse.protocol.HostExtensions
import io.github.mimichunterz.mobileuse.protocol.NodeState
import io.github.mimichunterz.mobileuse.protocol.ProtocolMethods
import io.github.mimichunterz.mobileuse.protocol.RawNode
import io.github.mimichunterz.mobileuse.protocol.Rect
import java.nio.charset.StandardCharsets
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertSame
import kotlin.test.assertTrue

class ProtocolContractTest {
    @Test
    fun `Kotlin singletons retain diagnostic names and wire identities`() {
        assertEquals("Null", ExtValue.Null.toString())
        assertEquals("Null", EvalData.Null.toString())
        assertEquals("EvalUnbound", EvalUnbound.toString())
        assertSame(ExtValue.Null, GeneratedWireCodec.decodeExtValue(JsonNull))
        assertSame(EvalData.Null, GeneratedWireCodec.decodeEvalData(JsonNull))
        val target = GeneratedWireCodec.encodeEvalTarget(EvalUnbound)
        assertEquals("""{"kind":"unbound"}""", JsonCodec.stringify(target))
        assertSame(EvalUnbound, GeneratedWireCodec.decodeEvalTarget(target))
        for (code in ErrorCode.values()) {
            assertSame(code, GeneratedWireCodec.decodeErrorCode(JsonString(code.wireValue)))
        }
        assertFailsWith<ProtocolDecodeException> { GeneratedWireCodec.decodeErrorCode(JsonString("invalid")) }
    }

    @Test
    fun `enum mismatch errors identify the declared type and offending value`() {
        val unknown = assertFailsWith<ProtocolDecodeException> {
            GeneratedWireCodec.decodeErrorCode(JsonString("invalidArgs"))
        }
        assertEquals("Unknown ErrorCode: invalidArgs", unknown.message)
        val wrongType = assertFailsWith<ProtocolDecodeException> {
            GeneratedWireCodec.decodeScreenUnit(JsonNumber.of(1))
        }
        assertEquals("Expected string for ScreenUnit, got JsonNumber", wrongType.message)
    }

    @Test
    fun `wire round trip distinguishes null results from cancellation and requests from events`() {
        val messages = listOf(
            RpcRequest("1", ProtocolMethods.UI_GET_TREE, null, null),
            RpcSuccessResponse("1", JsonNull),
            RpcErrorResponse("1", RpcError(ErrorCode.NOT_FOUND, "missing", null)),
            RpcCancel("1"),
            RpcEvent(ProtocolMethods.PING, null),
        )
        for (message in messages) {
            val wire = GeneratedWireCodec.encodeMessage(message)
            assertEquals(message, GeneratedWireCodec.decodeMessage(wire))
        }
    }

    @Test
    fun `wire escapes lone surrogates while streamed strings keep UTF8 replacement behavior`() {
        val key = "\uD800\uDC01\uD800"
        val text = "测试\uDFFF\u0001\n\"\\🙂"
        val message = RpcSuccessResponse("id", JsonObject(mapOf(key to JsonString(text))))
        val bytes = GeneratedWireCodec.encodeMessage(message)
        assertEquals("""{"id":"id","result":{"𐀁\ud800":"测试\udfff\u0001\n\"\\🙂"}}""", bytes.decodeToString())
        assertEquals(message, GeneratedWireCodec.decodeMessage(bytes))

        val writer = JsonStreamWriter(64, null)
        writer.string(text)
        assertEquals(""""测试?\u0001\n\"\\🙂"""", writer.toByteArray().decodeToString())
    }

    @Test
    fun `wire decoder rejects unexpected keys on strict RPC envelopes and params`() {
        assertFailsWith<ProtocolDecodeException> {
            GeneratedWireCodec.decodeMessage("""{"id":"1","method":"ui.getTree","extra":true}""".encodeToByteArray())
        }
        assertFailsWith<ProtocolDecodeException> {
            GeneratedWireCodec.decodeUiGetTreeParams(
                mapOf("includeHidden" to JsonBool(true), "unknown" to JsonNumber.of(1)),
            )
        }
        assertFailsWith<ProtocolDecodeException> {
            GeneratedWireCodec.decodeUiGetTreeParams(
                mapOf("includeHidden" to JsonNull),
            )
        }
        assertFailsWith<ProtocolDecodeException> {
            GeneratedWireCodec.decodeUiLocateParams(
                mapOf("localId" to JsonNumber.of(1), "extra" to JsonString("x")),
            )
        }
        assertFailsWith<ProtocolDecodeException> {
            GeneratedWireCodec.decodeUiLocateParams(
                mapOf("localId" to JsonNumber.of(0)),
            )
        }
        assertFailsWith<ProtocolDecodeException> {
            GeneratedWireCodec.decodeAndroidEvalParams(
                mapOf(
                    "dex" to JsonArray(listOf(JsonString("AA=="))),
                    "target" to JsonObject(mapOf("kind" to JsonString("unbound"), "extra" to JsonBool(true))),
                    "thread" to JsonString("main"),
                ),
            )
        }
        assertFailsWith<ProtocolDecodeException> {
            GeneratedWireCodec.decodeAndroidEvalParams(
                mapOf(
                    "dex" to JsonArray(emptyList()),
                    "target" to JsonObject(mapOf("kind" to JsonString("unbound"))),
                    "thread" to JsonString("main"),
                ),
            )
        }
    }

    @Test
    fun `strict variants check keys before reading the required literal`() {
        val invalid = mapOf(
            """{"kind":"node","unexpected":true}""" to "Unexpected field in EvalUnbound",
            """{}""" to "Missing required field 'kind' in EvalUnbound",
            """{"kind":null}""" to "Expected string for EvalUnbound.kind, got JsonNull",
            """{"kind":"node"}""" to "Expected EvalUnbound.kind == 'unbound', got 'node'",
        )
        for ((source, reason) in invalid) {
            val error = assertFailsWith<ProtocolDecodeException> {
                GeneratedWireCodec.decodeEvalUnbound(JsonCodec.parse(source))
            }
            assertEquals(reason, error.message)
        }
        assertSame(EvalUnbound, GeneratedWireCodec.decodeEvalUnbound(JsonCodec.parse("""{"kind":"unbound"}""")))
    }

    @Test
    fun `HostExtensions only serializes inside ext and round trips cleanly`() {
        val ext = HostExtensions.build {
            put("id", "host-id")
            put("origin", "custom")
            put("flag", true)
            put("count", 42)
            put("big", 9_007_199_254_740_991L)
            put("ratio", 1.5)
            putNull("empty")
            putArray("list", listOf(ExtValue.Int(1), ExtValue.String("a")))
            putObject("nested") {
                put("inner", false)
            }
        }

        val node = RawNode(
            id = 7,
            className = "com.example.Widget",
            simpleName = "Widget",
            bounds = Rect(0.0, 0.0, 10.0, 20.0),
            state = NodeState(enabled = true),
            actions = emptyList(),
            origin = "view",
            ext = ext,
        )
        val obj = GeneratedWireCodec.encodeRawNode(node)
        assertEquals(JsonNumber.of(7), obj.entries["id"])
        assertEquals(JsonString("view"), obj.entries["origin"])
        val extObj = obj.entries["ext"] as JsonObject
        assertEquals(JsonString("host-id"), extObj.entries["id"])
        assertEquals(JsonString("custom"), extObj.entries["origin"])
        assertEquals(node, GeneratedWireCodec.decodeRawNode(JsonCodec.parse(JsonCodec.stringify(obj))))
    }

    @Test
    fun `EvalData encodes scalars, collections, Handle, and Summary to v3 wire JSON consistently`() {
        val handle = EvalHandle("obj_0123456789abcdef0123456789abcdef", "android.widget.TextView")
        val summary = EvalValueSummary("CustomStruct", "CustomStruct(x: 1)")
        val eval = EvalValue(
            EvalData.Object(
                linkedMapOf(
                    "nullVal" to EvalData.Null,
                    "boolVal" to EvalData.Bool(true),
                    "intVal" to EvalData.Int(-9_007_199_254_740_991L),
                    "doubleVal" to EvalData.Double(2.25),
                    "strVal" to EvalData.String("ok"),
                    "arrVal" to EvalData.Array(listOf(EvalData.Int(1), EvalData.Handle(handle))),
                    "summaryVal" to EvalData.Summary(summary),
                ),
            ),
            handles = listOf(handle.handle),
        )

        val expectedWire =
            """{"value":{"nullVal":null,"boolVal":true,"intVal":-9007199254740991,"doubleVal":2.25,"strVal":"ok","arrVal":[1,{"handle":"obj_0123456789abcdef0123456789abcdef","type":"android.widget.TextView"}],"summaryVal":{"type":"CustomStruct","description":"CustomStruct(x: 1)"}},"handles":["obj_0123456789abcdef0123456789abcdef"]}"""

        val fromEncode = JsonCodec.stringify(GeneratedWireCodec.encodeEvalValue(eval))
        assertEquals(expectedWire, fromEncode)

        val writer = JsonStreamWriter(64, null)
        GeneratedWireCodec.writeEvalValue(eval, writer)
        val fromStream = String(writer.toByteArray(), StandardCharsets.UTF_8)
        assertEquals(expectedWire, fromStream)

        val responseWire = String(
            GeneratedWireCodec.encodeMessage(GeneratedWireCodec.asResponse(eval, "req-1")),
            StandardCharsets.UTF_8,
        )
        assertEquals("""{"id":"req-1","result":$expectedWire}""", responseWire)
    }

    @Test
    fun `EvalData encodes deeply nested structures iteratively without stack overflow`() {
        var current: EvalData = EvalData.Int(1)
        repeat(1500) {
            current = EvalData.Array(listOf(current))
        }
        val eval = EvalValue(current, emptyList())
        val fromEncode = JsonCodec.stringify(GeneratedWireCodec.encodeEvalValue(eval))
        val writer = JsonStreamWriter(64, null)
        GeneratedWireCodec.writeEvalValue(eval, writer)
        val fromStream = String(writer.toByteArray(), StandardCharsets.UTF_8)
        assertEquals(fromEncode, fromStream)
        assertTrue(fromStream.startsWith("""{"value":[[["""))
    }
}
