package io.github.mimichunterz.mobileuse.sdk

import io.github.mimichunterz.mobileuse.core.SessionObjects
import io.github.mimichunterz.mobileuse.protocol.EvalData
import io.github.mimichunterz.mobileuse.protocol.EvalHandle
import io.github.mimichunterz.mobileuse.protocol.EvalValue
import java.lang.reflect.Array
import java.util.IdentityHashMap

internal class EvalEncoder(
    private val objects: SessionObjects,
    private val checkActive: () -> Unit,
) {
    private val path = IdentityHashMap<Any, Boolean>()

    fun encodeValue(value: Any?): EvalValue {
        val handles = linkedSetOf<String>()
        val encode = DeepRecursiveFunction<Any?, EvalData> { item ->
            checkActive()
            scalar(item) ?: composite(requireNotNull(item), handles)
        }
        return EvalValue(encode(value), handles.toList())
    }

    private fun scalar(value: Any?): EvalData? = when (value) {
        null -> EvalData.Null
        is Unit -> EvalData.Null
        is Boolean -> EvalData.Bool(value)
        is Char, is CharSequence -> EvalData.String(value.toString())
        is Byte, is Short, is Int -> EvalData.Int((value as Number).toLong())
        is Long -> if (value in -9007199254740991L..9007199254740991L) EvalData.Int(value) else EvalData.String(value.toString())
        is Float, is Double -> {
            val number = (value as Number).toDouble()
            if (number.isFinite()) EvalData.Double(number) else EvalData.String(value.toString())
        }
        else -> null
    }

    private suspend fun DeepRecursiveScope<Any?, EvalData>.composite(value: Any, handles: MutableSet<String>): EvalData {
        if (path.put(value, true) != null) return handle(value, handles)
        return try {
            when {
                value is Map<*, *> -> {
                    if (hasUniqueStringKeys(value)) {
                        EvalData.Object(value.entries.associate { (key, item) -> (key as String) to callRecursive(item) })
                    } else {
                        EvalData.Array(value.entries.map { (key, item) -> EvalData.Array(listOf(callRecursive(key), callRecursive(item))) })
                    }
                }
                value is Collection<*> -> EvalData.Array(value.map { callRecursive(it) })
                value.javaClass.isArray -> EvalData.Array(List(Array.getLength(value)) { callRecursive(Array.get(value, it)) })
                else -> handle(value, handles)
            }
        } finally {
            path.remove(value)
        }
    }

    private fun hasUniqueStringKeys(value: Map<*, *>): Boolean {
        val seen = HashSet<String>()
        return value.keys.all {
            checkActive()
            it is String && seen.add(it)
        }
    }

    private fun handle(value: Any, handles: MutableSet<String>): EvalData {
        val id = objects.handle(value)
        handles.add(id)
        return EvalData.Handle(EvalHandle(id, value.javaClass.name))
    }
}
