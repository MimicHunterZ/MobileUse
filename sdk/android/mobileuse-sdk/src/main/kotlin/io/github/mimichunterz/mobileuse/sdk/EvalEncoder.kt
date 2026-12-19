package io.github.mimichunterz.mobileuse.sdk

import io.github.mimichunterz.mobileuse.core.SessionObjects
import io.github.mimichunterz.mobileuse.protocol.EvalHandle
import io.github.mimichunterz.mobileuse.protocol.JsonArray
import io.github.mimichunterz.mobileuse.protocol.JsonBool
import io.github.mimichunterz.mobileuse.protocol.JsonNull
import io.github.mimichunterz.mobileuse.protocol.JsonNumber
import io.github.mimichunterz.mobileuse.protocol.JsonObject
import io.github.mimichunterz.mobileuse.protocol.JsonString
import io.github.mimichunterz.mobileuse.protocol.JsonValue
import java.lang.reflect.Array
import java.util.IdentityHashMap

internal class EvalEncoder(private val objects: SessionObjects) {
    private val path = IdentityHashMap<Any, Boolean>()

    fun encode(value: Any?): JsonValue = when (value) {
        null -> JsonNull
        is Unit -> JsonNull
        is Boolean -> JsonBool(value)
        is Char, is CharSequence -> JsonString(value.toString())
        is Byte, is Short, is Int -> JsonNumber.of((value as Number).toInt())
        is Long -> if (value in -9007199254740991L..9007199254740991L) JsonNumber.of(value) else JsonString(value.toString())
        is Float, is Double -> {
            val number = (value as Number).toDouble()
            if (number.isFinite()) JsonNumber.of(number) else JsonString(value.toString())
        }
        else -> composite(value)
    }

    private fun composite(value: Any): JsonValue {
        if (path.put(value, true) != null) return handle(value)
        return try {
            when {
                value is Map<*, *> -> {
                    if (value.keys.all { it is String }) {
                        JsonObject(value.entries.associate { (key, item) -> (key as String) to encode(item) })
                    } else {
                        JsonArray(value.entries.map { (key, item) -> JsonArray(listOf(encode(key), encode(item))) })
                    }
                }
                value is Collection<*> -> JsonArray(value.map(::encode))
                value.javaClass.isArray -> JsonArray(List(Array.getLength(value)) { encode(Array.get(value, it)) })
                else -> handle(value)
            }
        } finally {
            path.remove(value)
        }
    }

    private fun handle(value: Any) = EvalHandle(objects.handle(value), value.javaClass.name).toJson()
}
