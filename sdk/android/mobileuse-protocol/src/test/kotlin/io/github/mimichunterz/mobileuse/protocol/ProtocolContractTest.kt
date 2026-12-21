package io.github.mimichunterz.mobileuse.protocol

import java.nio.charset.StandardCharsets
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ProtocolContractTest {
    @Test
    fun `wire round trip distinguishes null results from cancellation and requests from events`() {
        val messages = listOf(
            RpcRequest("1", ProtocolMethods.UI_GET_TREE),
            RpcSuccessResponse("1", JsonNull),
            RpcErrorResponse("1", RpcError(ErrorCode.NOT_FOUND, "missing")),
            RpcCancel("1"),
            RpcEvent(ProtocolMethods.PING),
        )
        for (message in messages) {
            val wire = JsonCodec.stringify(message.toJson())
            assertEquals(message, RpcMessage.fromJson(JsonCodec.parse(wire)))
        }
    }

    @Test
    fun `HostExtensions is immutable, validates finite doubles, and only serializes inside ext`() {
        val sourceList = mutableListOf<ExtValue>(ExtValue.Int(1), ExtValue.String("a"))
        val ext = HostExtensions.build {
            put("id", "host-id")
            put("origin", "custom")
            put("flag", true)
            put("count", 42)
            put("big", 9_007_199_254_740_991L)
            put("ratio", 1.5)
            putNull("empty")
            putArray("list", sourceList)
            putObject("nested") {
                put("inner", false)
            }
        }
        sourceList.add(ExtValue.Bool(false))
        assertEquals(2, (ext.entries["list"] as ExtValue.Array).items.size)
        assertFailsWith<UnsupportedOperationException> {
            @Suppress("UNCHECKED_CAST")
            (ext.entries as MutableMap<String, ExtValue>)["mutated"] = ExtValue.Bool(true)
        }
        assertNull(HostExtensions.buildOrNull {})
        assertFailsWith<IllegalArgumentException> { ExtValue.Double(Double.NaN) }
        assertFailsWith<IllegalArgumentException> { ExtValue.Double(Double.POSITIVE_INFINITY) }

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
        val obj = node.toJson()
        assertEquals(JsonNumber.of(7), obj.entries["id"])
        assertEquals(JsonString("view"), obj.entries["origin"])
        val extObj = obj.entries["ext"] as JsonObject
        assertEquals(JsonString("host-id"), extObj.entries["id"])
        assertEquals(JsonString("custom"), extObj.entries["origin"])
        assertEquals(node, RawNode.fromJson(JsonCodec.parse(JsonCodec.stringify(obj))))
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
        )

        val expectedWire =
            """{"value":{"nullVal":null,"boolVal":true,"intVal":-9007199254740991,"doubleVal":2.25,"strVal":"ok","arrVal":[1,{"handle":"obj_0123456789abcdef0123456789abcdef","type":"android.widget.TextView"}],"summaryVal":{"type":"CustomStruct","description":"CustomStruct(x: 1)"}}}"""

        val fromToJson = JsonCodec.stringify(eval.toJson())
        assertEquals(expectedWire, fromToJson)

        val writer = JsonStreamWriter()
        eval.writeJson(writer)
        val fromStream = String(writer.toByteArray(), StandardCharsets.UTF_8)
        assertEquals(expectedWire, fromStream)

        val responseWire = String(RpcCodec.encode(eval.asResponse("req-1")), StandardCharsets.UTF_8)
        assertEquals("""{"id":"req-1","result":$expectedWire}""", responseWire)

        assertFailsWith<IllegalArgumentException> { EvalData.Double(Double.NaN) }
        assertFailsWith<IllegalArgumentException> { EvalData.Double(Double.NEGATIVE_INFINITY) }
    }

    @Test
    fun `EvalData encodes deeply nested structures iteratively without stack overflow`() {
        var current: EvalData = EvalData.Int(1)
        repeat(1500) {
            current = EvalData.Array(listOf(current))
        }
        val eval = EvalValue(current)
        val fromToJson = JsonCodec.stringify(eval.toJson())
        val writer = JsonStreamWriter()
        eval.writeJson(writer)
        val fromStream = String(writer.toByteArray(), StandardCharsets.UTF_8)
        assertEquals(fromToJson, fromStream)
        assertTrue(fromStream.startsWith("""{"value":[[["""))
    }
}
