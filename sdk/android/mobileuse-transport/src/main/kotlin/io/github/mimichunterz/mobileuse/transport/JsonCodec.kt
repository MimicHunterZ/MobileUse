package io.github.mimichunterz.mobileuse.transport

import java.math.BigDecimal

// Zero-dependency JSON AST and RFC 8259 codec to avoid third-party JSON library conflicts in host apps.
internal sealed interface JsonValue

internal object JsonNull : JsonValue {
    override fun toString(): String = "JsonNull"
}

internal data class JsonBool(val value: Boolean) : JsonValue

internal class JsonNumber private constructor(
    val raw: String,
    private val numericValue: BigDecimal,
) : JsonValue {
    fun toInt(): Int = numericValue.intValueExact()

    fun toLong(): Long = numericValue.longValueExact()

    fun toDouble(): Double = numericValue.toDouble()

    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (other !is JsonNumber) return false
        return numericValue.compareTo(other.numericValue) == 0
    }

    override fun hashCode(): Int = numericValue.stripTrailingZeros().hashCode()

    override fun toString(): String = "JsonNumber($raw)"

    companion object {
        fun of(value: Int): JsonNumber = JsonNumber(value.toString(), BigDecimal.valueOf(value.toLong()))

        fun of(value: Long): JsonNumber = JsonNumber(value.toString(), BigDecimal.valueOf(value))

        fun of(value: Double): JsonNumber {
            require(value.isFinite()) { "JSON numbers must be finite: $value" }
            val bd = BigDecimal.valueOf(value)
            val text = if (value % 1.0 == 0.0 && value >= Long.MIN_VALUE && value <= Long.MAX_VALUE) {
                value.toLong().toString()
            } else {
                value.toString()
            }
            return JsonNumber(text, bd)
        }

        fun parse(raw: String): JsonNumber = JsonNumber(raw, BigDecimal(raw))
    }
}

internal data class JsonString(val value: String) : JsonValue

internal data class JsonArray(val items: List<JsonValue>) : JsonValue

internal data class JsonObject(val entries: Map<String, JsonValue>) : JsonValue {
    fun require(key: String, owner: String): JsonValue {
        return entries[key] ?: throw ProtocolDecodeException("Missing required field '$key' in $owner")
    }
}

internal class ProtocolDecodeException(message: String, cause: Throwable? = null) : RuntimeException(message, cause)

internal object JsonCodec {
    fun parse(input: String): JsonValue = JsonParser(input).parse()

    fun encode(value: JsonValue): ByteArray {
        val writer = JsonStreamWriter(256, null)
        writer.jsonValue(value)
        return writer.toByteArray()
    }

    fun stringify(value: JsonValue): String = encode(value).decodeToString()

    fun asObject(value: JsonValue, label: String): JsonObject =
        value as? JsonObject ?: throw ProtocolDecodeException("Expected object for $label, got ${value::class.simpleName}")

    fun asArray(value: JsonValue, label: String): JsonArray =
        value as? JsonArray ?: throw ProtocolDecodeException("Expected array for $label, got ${value::class.simpleName}")

    fun asString(value: JsonValue, label: String): String =
        (value as? JsonString)?.value
            ?: throw ProtocolDecodeException("Expected string for $label, got ${value::class.simpleName}")

    fun asBoolean(value: JsonValue, label: String): Boolean =
        (value as? JsonBool)?.value
            ?: throw ProtocolDecodeException("Expected boolean for $label, got ${value::class.simpleName}")

    fun asInt(value: JsonValue, label: String): Int {
        val num = value as? JsonNumber
            ?: throw ProtocolDecodeException("Expected integer for $label, got ${value::class.simpleName}")
        return try {
            num.toInt()
        } catch (e: ArithmeticException) {
            throw ProtocolDecodeException("Expected 32-bit integer for $label, got ${num.raw}", e)
        }
    }

    fun asLong(value: JsonValue, label: String): Long {
        val num = value as? JsonNumber
            ?: throw ProtocolDecodeException("Expected int64 for $label, got ${value::class.simpleName}")
        return try {
            num.toLong()
        } catch (e: ArithmeticException) {
            throw ProtocolDecodeException("Expected 64-bit integer for $label, got ${num.raw}", e)
        }
    }

    fun asDouble(value: JsonValue, label: String): Double {
        val num = value as? JsonNumber
            ?: throw ProtocolDecodeException("Expected number for $label, got ${value::class.simpleName}")
        return num.toDouble()
    }
}
