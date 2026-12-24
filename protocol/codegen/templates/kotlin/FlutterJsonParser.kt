private sealed interface FlutterJsonValue
private object FlutterJsonNull : FlutterJsonValue {
    override fun toString(): String = "FlutterJsonNull"
}
private data class FlutterJsonBool(val value: Boolean) : FlutterJsonValue
private class FlutterJsonNumber(val raw: String, private val numericValue: BigDecimal) : FlutterJsonValue {
    fun toInt(): Int = numericValue.intValueExact()
    fun toLong(): Long = numericValue.longValueExact()
    fun toDouble(): Double = numericValue.toDouble()
}
private data class FlutterJsonString(val value: String) : FlutterJsonValue
private data class FlutterJsonArray(val items: List<FlutterJsonValue>) : FlutterJsonValue
private data class FlutterJsonObject(val entries: Map<String, FlutterJsonValue>) : FlutterJsonValue {
    fun require(key: String, owner: String): FlutterJsonValue =
        entries[key] ?: throw FlutterDecodeException("Missing required field '$key' in $owner")
}

private object FlutterJsonCodec {
    fun parse(input: String): FlutterJsonValue {
        val parser = Parser(input)
        val value = parser.parseValue()
        parser.skipWhitespace()
        if (!parser.isAtEnd()) {
            throw FlutterDecodeException("Unexpected trailing character at index ${parser.index}")
        }
        return value
    }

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

    private class Parser(private val src: String) {
        var index: Int = 0

        fun isAtEnd(): Boolean = index >= src.length

        fun skipWhitespace() {
            while (index < src.length && src[index] in " \t\r\n") index++
        }

        fun parseValue(): FlutterJsonValue {
            skipWhitespace()
            if (isAtEnd()) throw FlutterDecodeException("Unexpected end of JSON input")
            return when (src[index]) {
                '{' -> parseObject()
                '[' -> parseArray()
                '"' -> FlutterJsonString(parseString())
                't' -> {
                    expectLiteral("true")
                    FlutterJsonBool(true)
                }
                'f' -> {
                    expectLiteral("false")
                    FlutterJsonBool(false)
                }
                'n' -> {
                    expectLiteral("null")
                    FlutterJsonNull
                }
                '-', in '0'..'9' -> parseNumber()
                else -> throw FlutterDecodeException("Unexpected character '${src[index]}' at index $index")
            }
        }

        private fun parseObject(): FlutterJsonObject {
            index++
            skipWhitespace()
            val map = LinkedHashMap<String, FlutterJsonValue>()
            if (!isAtEnd() && src[index] == '}') {
                index++
                return FlutterJsonObject(map)
            }
            while (true) {
                skipWhitespace()
                if (isAtEnd() || src[index] != '"') {
                    throw FlutterDecodeException("Expected string key at index $index")
                }
                val key = parseString()
                skipWhitespace()
                if (isAtEnd() || src[index] != ':') {
                    throw FlutterDecodeException("Expected ':' after key '$key' at index $index")
                }
                index++
                map[key] = parseValue()
                skipWhitespace()
                if (isAtEnd()) throw FlutterDecodeException("Unterminated object")
                when (src[index]) {
                    ',' -> index++
                    '}' -> {
                        index++
                        return FlutterJsonObject(map)
                    }
                    else -> throw FlutterDecodeException("Expected ',' or '}' at index $index")
                }
            }
        }

        private fun parseArray(): FlutterJsonArray {
            index++
            skipWhitespace()
            val list = ArrayList<FlutterJsonValue>()
            if (!isAtEnd() && src[index] == ']') {
                index++
                return FlutterJsonArray(list)
            }
            while (true) {
                list.add(parseValue())
                skipWhitespace()
                if (isAtEnd()) throw FlutterDecodeException("Unterminated array")
                when (src[index]) {
                    ',' -> index++
                    ']' -> {
                        index++
                        return FlutterJsonArray(list)
                    }
                    else -> throw FlutterDecodeException("Expected ',' or ']' at index $index")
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
                        if (isAtEnd()) throw FlutterDecodeException("Unterminated escape sequence")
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
                                    throw FlutterDecodeException("Incomplete \\u escape at index $index")
                                }
                                val hex = src.substring(index, index + 4)
                                val code = hex.toIntOrNull(16)
                                    ?: throw FlutterDecodeException("Invalid \\u escape: \\u$hex")
                                sb.append(code.toChar())
                                index += 4
                            }
                            else -> throw FlutterDecodeException("Invalid escape '\\$esc' at index ${index - 1}")
                        }
                    }
                    else -> {
                        if (ch.code < 0x20) {
                            throw FlutterDecodeException("Unescaped control char in string at index ${index - 1}")
                        }
                        sb.append(ch)
                    }
                }
            }
            throw FlutterDecodeException("Unterminated string")
        }

        private fun parseNumber(): FlutterJsonNumber {
            val start = index
            if (src[index] == '-') index++
            if (isAtEnd() || src[index] !in '0'..'9') {
                throw FlutterDecodeException("Invalid number at index $start")
            }
            if (src[index] == '0') {
                index++
            } else {
                while (!isAtEnd() && src[index] in '0'..'9') index++
            }
            if (!isAtEnd() && src[index] == '.') {
                index++
                if (isAtEnd() || src[index] !in '0'..'9') {
                    throw FlutterDecodeException("Invalid fractional number at index $start")
                }
                while (!isAtEnd() && src[index] in '0'..'9') index++
            }
            if (!isAtEnd() && (src[index] == 'e' || src[index] == 'E')) {
                index++
                if (!isAtEnd() && (src[index] == '+' || src[index] == '-')) index++
                if (isAtEnd() || src[index] !in '0'..'9') {
                    throw FlutterDecodeException("Invalid exponent in number at index $start")
                }
                while (!isAtEnd() && src[index] in '0'..'9') index++
            }
            val raw = src.substring(start, index)
            return FlutterJsonNumber(raw, BigDecimal(raw))
        }

        private fun expectLiteral(literal: String) {
            if (!src.startsWith(literal, index)) {
                throw FlutterDecodeException("Expected '$literal' at index $index")
            }
            index += literal.length
        }
    }
}
