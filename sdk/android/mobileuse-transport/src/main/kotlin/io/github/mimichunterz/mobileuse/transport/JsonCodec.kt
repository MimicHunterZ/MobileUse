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
    fun parse(input: String): JsonValue {
        val parser = Parser(input)
        val value = parser.parseValue()
        parser.skipWhitespace()
        if (!parser.isAtEnd()) {
            throw ProtocolDecodeException("Unexpected trailing character at index ${parser.index}")
        }
        return value
    }

    fun stringify(value: JsonValue): String {
        val sb = StringBuilder()
        DeepRecursiveFunction<JsonValue, Unit> { writeValue(it, sb) }(value)
        return sb.toString()
    }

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

    private suspend fun DeepRecursiveScope<JsonValue, Unit>.writeValue(value: JsonValue, sb: StringBuilder) {
        when (value) {
            JsonNull -> sb.append("null")
            is JsonBool -> sb.append(if (value.value) "true" else "false")
            is JsonNumber -> sb.append(value.raw)
            is JsonString -> writeString(value.value, sb)
            is JsonArray -> {
                sb.append('[')
                value.items.forEachIndexed { i, item ->
                    if (i > 0) sb.append(',')
                    callRecursive(item)
                }
                sb.append(']')
            }
            is JsonObject -> {
                sb.append('{')
                var first = true
                for ((k, v) in value.entries) {
                    if (!first) sb.append(',')
                    first = false
                    writeString(k, sb)
                    sb.append(':')
                    callRecursive(v)
                }
                sb.append('}')
            }
        }
    }

    private fun writeString(text: String, sb: StringBuilder) {
        sb.append('"')
        for (i in text.indices) {
            when (val ch = text[i]) {
                '"' -> sb.append("\\\"")
                '\\' -> sb.append("\\\\")
                '\b' -> sb.append("\\b")
                '\u000C' -> sb.append("\\f")
                '\n' -> sb.append("\\n")
                '\r' -> sb.append("\\r")
                '\t' -> sb.append("\\t")
                else -> {
                    val unpaired = (ch.isHighSurrogate() && text.getOrNull(i + 1)?.isLowSurrogate() != true) ||
                        (ch.isLowSurrogate() && text.getOrNull(i - 1)?.isHighSurrogate() != true)
                    if (ch.code < 0x20 || unpaired) {
                        sb.append("\\u").append(ch.code.toString(16).padStart(4, '0'))
                    } else {
                        sb.append(ch)
                    }
                }
            }
        }
        sb.append('"')
    }

    private class Parser(private val src: String) {
        var index: Int = 0

        fun isAtEnd(): Boolean = index >= src.length

        fun skipWhitespace() {
            while (index < src.length && src[index] in " \t\r\n") {
                index++
            }
        }

        fun parseValue(): JsonValue {
            skipWhitespace()
            if (isAtEnd()) throw ProtocolDecodeException("Unexpected end of JSON input")
            return when (src[index]) {
                '{' -> parseObject()
                '[' -> parseArray()
                '"' -> JsonString(parseString())
                't' -> {
                    expectLiteral("true")
                    JsonBool(true)
                }
                'f' -> {
                    expectLiteral("false")
                    JsonBool(false)
                }
                'n' -> {
                    expectLiteral("null")
                    JsonNull
                }
                '-', in '0'..'9' -> parseNumber()
                else -> throw ProtocolDecodeException("Unexpected character '${src[index]}' at index $index")
            }
        }

        private fun parseObject(): JsonObject {
            index++
            skipWhitespace()
            val map = LinkedHashMap<String, JsonValue>()
            if (!isAtEnd() && src[index] == '}') {
                index++
                return JsonObject(map)
            }
            while (true) {
                skipWhitespace()
                if (isAtEnd() || src[index] != '"') {
                    throw ProtocolDecodeException("Expected string key at index $index")
                }
                val key = parseString()
                skipWhitespace()
                if (isAtEnd() || src[index] != ':') {
                    throw ProtocolDecodeException("Expected ':' after key '$key' at index $index")
                }
                index++
                map[key] = parseValue()
                skipWhitespace()
                if (isAtEnd()) throw ProtocolDecodeException("Unterminated object")
                when (src[index]) {
                    ',' -> index++
                    '}' -> {
                        index++
                        return JsonObject(map)
                    }
                    else -> throw ProtocolDecodeException("Expected ',' or '}' at index $index")
                }
            }
        }

        private fun parseArray(): JsonArray {
            index++
            skipWhitespace()
            val list = ArrayList<JsonValue>()
            if (!isAtEnd() && src[index] == ']') {
                index++
                return JsonArray(list)
            }
            while (true) {
                list.add(parseValue())
                skipWhitespace()
                if (isAtEnd()) throw ProtocolDecodeException("Unterminated array")
                when (src[index]) {
                    ',' -> index++
                    ']' -> {
                        index++
                        return JsonArray(list)
                    }
                    else -> throw ProtocolDecodeException("Expected ',' or ']' at index $index")
                }
            }
        }

        private fun parseString(): String {
            index++
            val sb = StringBuilder()
            while (!isAtEnd()) {
                when (val ch = src[index++]) {
                    '"' -> return sb.toString()
                    '\\' -> {
                        if (isAtEnd()) throw ProtocolDecodeException("Unterminated escape sequence")
                        when (val esc = src[index++]) {
                            '"' -> sb.append('"')
                            '\\' -> sb.append('\\')
                            '/' -> sb.append('/')
                            'b' -> sb.append('\b')
                            'f' -> sb.append('\u000C')
                            'n' -> sb.append('\n')
                            'r' -> sb.append('\r')
                            't' -> sb.append('\t')
                            'u' -> {
                                if (index + 4 > src.length) {
                                    throw ProtocolDecodeException("Incomplete \\u escape at index $index")
                                }
                                val hex = src.substring(index, index + 4)
                                val code = hex.toIntOrNull(16)
                                    ?: throw ProtocolDecodeException("Invalid \\u escape: \\u$hex")
                                sb.append(code.toChar())
                                index += 4
                            }
                            else -> throw ProtocolDecodeException("Invalid escape '\\$esc' at index ${index - 1}")
                        }
                    }
                    else -> {
                        if (ch.code < 0x20) {
                            throw ProtocolDecodeException("Unescaped control char in string at index ${index - 1}")
                        }
                        sb.append(ch)
                    }
                }
            }
            throw ProtocolDecodeException("Unterminated string")
        }

        private fun parseNumber(): JsonNumber {
            val start = index
            if (src[index] == '-') index++
            if (isAtEnd() || src[index] !in '0'..'9') {
                throw ProtocolDecodeException("Invalid number at index $start")
            }
            if (src[index] == '0') {
                index++
            } else {
                while (!isAtEnd() && src[index] in '0'..'9') index++
            }
            if (!isAtEnd() && src[index] == '.') {
                index++
                if (isAtEnd() || src[index] !in '0'..'9') {
                    throw ProtocolDecodeException("Invalid fractional number at index $start")
                }
                while (!isAtEnd() && src[index] in '0'..'9') index++
            }
            if (!isAtEnd() && (src[index] == 'e' || src[index] == 'E')) {
                index++
                if (!isAtEnd() && (src[index] == '+' || src[index] == '-')) index++
                if (isAtEnd() || src[index] !in '0'..'9') {
                    throw ProtocolDecodeException("Invalid exponent in number at index $start")
                }
                while (!isAtEnd() && src[index] in '0'..'9') index++
            }
            return JsonNumber.parse(src.substring(start, index))
        }

        private fun expectLiteral(literal: String) {
            if (!src.startsWith(literal, index)) {
                throw ProtocolDecodeException("Expected '$literal' at index $index")
            }
            index += literal.length
        }
    }
}
