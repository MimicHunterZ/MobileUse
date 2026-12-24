package io.github.mimichunterz.mobileuse.protocol

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull

class ProtocolContractTest {
    @Test
    fun `RPC protocol version matches the current contract`() {
        assertEquals(1, ProtocolConstants.PROTOCOL_VERSION)
    }

    @Test
    fun `HostExtensions is immutable and validates finite doubles`() {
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
    }

    @Test
    fun `EvalData validates finite doubles`() {
        assertFailsWith<IllegalArgumentException> { EvalData.Double(Double.NaN) }
        assertFailsWith<IllegalArgumentException> { EvalData.Double(Double.NEGATIVE_INFINITY) }
    }
}
