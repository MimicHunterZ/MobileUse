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
