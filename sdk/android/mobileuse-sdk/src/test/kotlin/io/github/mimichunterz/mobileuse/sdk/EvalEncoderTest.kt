package io.github.mimichunterz.mobileuse.sdk

import io.github.mimichunterz.mobileuse.core.SessionObjects
import io.github.mimichunterz.mobileuse.protocol.EvalData
import io.github.mimichunterz.mobileuse.protocol.EvalHandle
import io.github.mimichunterz.mobileuse.protocol.EvalValue
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue

class EvalEncoderTest {
    private class SampleObject

    @Test
    fun encodesScalarsSafeAndUnsafeNumbersAndNonFiniteFloats() {
        val encoder = EvalEncoder(SessionObjects()) {}

        assertEquals(EvalValue(EvalData.Null, emptyList()), encoder.encodeValue(null))
        assertEquals(EvalValue(EvalData.Null, emptyList()), encoder.encodeValue(Unit))
        assertEquals(EvalValue(EvalData.Bool(true), emptyList()), encoder.encodeValue(true))
        assertEquals(EvalValue(EvalData.String("A"), emptyList()), encoder.encodeValue('A'))
        assertEquals(EvalValue(EvalData.String("hello"), emptyList()), encoder.encodeValue(StringBuilder("hello")))
        assertEquals(EvalValue(EvalData.Int(7L), emptyList()), encoder.encodeValue(7.toByte()))
        assertEquals(EvalValue(EvalData.Int(-12L), emptyList()), encoder.encodeValue((-12).toShort()))
        assertEquals(EvalValue(EvalData.Int(42L), emptyList()), encoder.encodeValue(42))
        assertEquals(EvalValue(EvalData.Int(9_007_199_254_740_991L), emptyList()), encoder.encodeValue(9_007_199_254_740_991L))
        assertEquals(EvalValue(EvalData.Int(-9_007_199_254_740_991L), emptyList()), encoder.encodeValue(-9_007_199_254_740_991L))
        assertEquals(EvalValue(EvalData.String("9007199254740992"), emptyList()), encoder.encodeValue(9_007_199_254_740_992L))
        assertEquals(EvalValue(EvalData.String("-9007199254740992"), emptyList()), encoder.encodeValue(-9_007_199_254_740_992L))
        assertEquals(EvalValue(EvalData.Double(1.5), emptyList()), encoder.encodeValue(1.5f))
        assertEquals(EvalValue(EvalData.Double(3.25), emptyList()), encoder.encodeValue(3.25))
        assertEquals(EvalValue(EvalData.String("NaN"), emptyList()), encoder.encodeValue(Double.NaN))
        assertEquals(EvalValue(EvalData.String("Infinity"), emptyList()), encoder.encodeValue(Double.POSITIVE_INFINITY))
        assertEquals(EvalValue(EvalData.String("-Infinity"), emptyList()), encoder.encodeValue(Float.NEGATIVE_INFINITY))
    }

    @Test
    fun reportsOnlyDistinctHandlesWrittenForThisValueIncludingReusedObjects() {
        val objects = SessionObjects()
        val encoder = EvalEncoder(objects) {}
        val reused = SampleObject()
        val other = SampleObject()
        val reusedId = objects.handle(reused)
        val otherId = objects.handle(other)
        val businessData = mapOf("handle" to otherId, "type" to "BusinessData")

        assertEquals(listOf(otherId), encoder.encodeValue(other).handles)
        val result = encoder.encodeValue(listOf(reused, mapOf("nested" to reused), businessData))
        assertEquals(listOf(reusedId), result.handles)
        assertEquals(emptyList(), encoder.encodeValue(businessData).handles)
    }

    @Test
    fun encodesCollectionsArraysMapsHandlesAndCyclesIntoTypedEvalData() {
        val objects = SessionObjects()
        val encoder = EvalEncoder(objects) {}

        val obj = SampleObject()
        val encodedObj = encoder.encodeValue(obj)
        val handleVariant = assertIs<EvalData.Handle>(encodedObj.value)
        assertTrue(handleVariant.value.handle.startsWith("obj_"))
        assertEquals(SampleObject::class.java.name, handleVariant.value.type)
        assertEquals(obj, objects.resolve(handleVariant.value.handle))

        val cyclic = ArrayList<Any?>()
        cyclic.add("head")
        cyclic.add(cyclic)
        val encodedCycle = encoder.encodeValue(cyclic)
        val cycleArr = assertIs<EvalData.Array>(encodedCycle.value)
        assertEquals(EvalData.String("head"), cycleArr.items[0])
        val cycleHandle = assertIs<EvalData.Handle>(cycleArr.items[1])
        assertEquals(listOf(cycleHandle.value.handle), encodedCycle.handles)
        assertEquals(EvalHandle(objects.handle(cyclic), ArrayList::class.java.name), cycleHandle.value)

        val stringMap = linkedMapOf<String, Any?>("a" to 1, "b" to intArrayOf(2, 3), "c" to obj)
        val encodedMap = encoder.encodeValue(stringMap)
        assertEquals(
            EvalData.Object(
                linkedMapOf(
                    "a" to EvalData.Int(1L),
                    "b" to EvalData.Array(listOf(EvalData.Int(2L), EvalData.Int(3L))),
                    "c" to handleVariant,
                ),
            ),
            encodedMap.value,
        )

        val mixedMap = linkedMapOf<Any, Any?>(1 to "one", "two" to 2)
        assertEquals(
            EvalData.Array(
                listOf(
                    EvalData.Array(listOf(EvalData.Int(1L), EvalData.String("one"))),
                    EvalData.Array(listOf(EvalData.String("two"), EvalData.Int(2L))),
                ),
            ),
            encoder.encodeValue(mixedMap).value,
        )
    }
}
