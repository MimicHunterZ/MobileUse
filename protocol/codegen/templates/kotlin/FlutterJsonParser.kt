private sealed interface FlutterJsonValue
private object FlutterJsonNull : FlutterJsonValue {
    override fun toString(): String = "FlutterJsonNull"
}
private data class FlutterJsonBool(val value: Boolean) : FlutterJsonValue
private class FlutterJsonNumber(val raw: String, private val numericValue: BigDecimal) : FlutterJsonValue {
    fun toInt(): Int = numericValue.intValueExact()
    fun toLong(): Long = numericValue.longValueExact()
    fun toDouble(): Double = numericValue.toDouble()

    companion object {
        fun parse(raw: String): FlutterJsonNumber = FlutterJsonNumber(raw, BigDecimal(raw))
    }
}
private data class FlutterJsonString(val value: String) : FlutterJsonValue
private data class FlutterJsonArray(val items: List<FlutterJsonValue>) : FlutterJsonValue
private data class FlutterJsonObject(val entries: Map<String, FlutterJsonValue>) : FlutterJsonValue {
    fun require(key: String, owner: String): FlutterJsonValue =
        entries[key] ?: throw FlutterDecodeException("Missing required field '$key' in $owner")
}

private object FlutterJsonCodec {
    fun parse(input: String): FlutterJsonValue = FlutterJsonParser(input).parse()

    fun asObject(value: FlutterJsonValue, label: String): FlutterJsonObject =
        value as? FlutterJsonObject ?: throw FlutterDecodeException("Expected object for $label, got ${value::class.simpleName}")

    fun asArray(value: FlutterJsonValue, label: String): FlutterJsonArray =
        value as? FlutterJsonArray ?: throw FlutterDecodeException("Expected array for $label, got ${value::class.simpleName}")

    fun asString(value: FlutterJsonValue, label: String): String =
        (value as? FlutterJsonString)?.value
            ?: throw FlutterDecodeException("Expected string for $label, got ${value::class.simpleName}")

    fun asBoolean(value: FlutterJsonValue, label: String): Boolean =
        (value as? FlutterJsonBool)?.value
            ?: throw FlutterDecodeException("Expected boolean for $label, got ${value::class.simpleName}")

    fun asInt(value: FlutterJsonValue, label: String): Int {
        val num = value as? FlutterJsonNumber
            ?: throw FlutterDecodeException("Expected integer for $label, got ${value::class.simpleName}")
        return try {
            num.toInt()
        } catch (e: ArithmeticException) {
            throw FlutterDecodeException("Expected 32-bit integer for $label, got ${num.raw}", e)
        }
    }

    fun asLong(value: FlutterJsonValue, label: String): Long {
        val num = value as? FlutterJsonNumber
            ?: throw FlutterDecodeException("Expected int64 for $label, got ${value::class.simpleName}")
        return try {
            num.toLong()
        } catch (e: ArithmeticException) {
            throw FlutterDecodeException("Expected 64-bit integer for $label, got ${num.raw}", e)
        }
    }

    fun asDouble(value: FlutterJsonValue, label: String): Double {
        val num = value as? FlutterJsonNumber
            ?: throw FlutterDecodeException("Expected number for $label, got ${value::class.simpleName}")
        return num.toDouble()
    }

    fun quote(value: String): String {
        val sb = StringBuilder(value.length + 2)
        sb.append('"')
        for (ch in value) {
            when (ch) {
                '"' -> sb.append("\\\"")
                '\\' -> sb.append("\\\\")
                '\b' -> sb.append("\\b")
                '\u000C' -> sb.append("\\f")
                '\n' -> sb.append("\\n")
                '\r' -> sb.append("\\r")
                '\t' -> sb.append("\\t")
                else -> if (ch.code < 0x20) {
                    sb.append(String.format("\\u%04x", ch.code))
                } else {
                    sb.append(ch)
                }
            }
        }
        sb.append('"')
        return sb.toString()
    }
}
