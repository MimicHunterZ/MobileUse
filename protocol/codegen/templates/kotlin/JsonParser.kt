internal class JsonParser(private val src: String) {
    private var index = 0

    fun parse(): JsonValue {
        val value = parseValue()
        skipWhitespace()
        if (!isAtEnd()) throw ProtocolDecodeException("Unexpected trailing character at index $index")
        return value
    }

    private fun isAtEnd(): Boolean = index >= src.length

    private fun skipWhitespace() {
        while (!isAtEnd() && src[index] in " \t\r\n") index++
    }

    private fun consume(char: Char): Boolean {
        if (isAtEnd() || src[index] != char) return false
        index++
        return true
    }

    private fun parseValue(): JsonValue {
        skipWhitespace()
        if (isAtEnd()) throw ProtocolDecodeException("Unexpected end of JSON input")
        return when (src[index]) {
            '{' -> parseObject()
            '[' -> parseArray()
            '"' -> JsonString(parseString())
            't' -> literal("true", JsonBool(true))
            'f' -> literal("false", JsonBool(false))
            'n' -> literal("null", JsonNull)
            '-', in '0'..'9' -> parseNumber()
            else -> throw ProtocolDecodeException("Unexpected character '${src[index]}' at index $index")
        }
    }

    private inline fun container(close: Char, kind: String, readItem: () -> Unit) {
        index++
        skipWhitespace()
        if (consume(close)) return
        do {
            readItem()
            skipWhitespace()
            if (consume(close)) return
            if (isAtEnd()) throw ProtocolDecodeException("Unterminated $kind")
        } while (consume(','))
        throw ProtocolDecodeException("Expected ',' or '$close' at index $index")
    }

    private fun parseObject(): JsonObject {
        val map = LinkedHashMap<String, JsonValue>()
        container('}', "object") {
            skipWhitespace()
            if (isAtEnd() || src[index] != '"') throw ProtocolDecodeException("Expected string key at index $index")
            val key = parseString()
            skipWhitespace()
            if (!consume(':')) throw ProtocolDecodeException("Expected ':' after key '$key' at index $index")
            map[key] = parseValue()
        }
        return JsonObject(map)
    }

    private fun parseArray(): JsonArray {
        val list = ArrayList<JsonValue>()
        container(']', "array") { list.add(parseValue()) }
        return JsonArray(list)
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
                        '"', '\\', '/' -> sb.append(esc)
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
        consume('-')
        if (!consume('0')) digits(start, "number")
        if (consume('.')) digits(start, "fractional number")
        if (consume('e') || consume('E')) {
            if (!consume('+')) consume('-')
            digits(start, "exponent in number")
        }
        return JsonNumber.parse(src.substring(start, index))
    }

    private fun digits(start: Int, kind: String) {
        val first = index
        while (!isAtEnd() && src[index] in '0'..'9') index++
        if (first == index) throw ProtocolDecodeException("Invalid $kind at index $start")
    }

    private fun literal(text: String, value: JsonValue): JsonValue {
        if (!src.startsWith(text, index)) throw ProtocolDecodeException("Expected '$text' at index $index")
        index += text.length
        return value
    }
}

private inline fun <reified T : JsonValue> JsonValue.expect(label: String, kind: String): T =
    this as? T ?: throw ProtocolDecodeException("Expected $kind for $label, got ${this::class.simpleName}")

internal fun JsonValue.asObject(label: String): JsonObject = expect(label, "object")

internal fun JsonValue.asArray(label: String): JsonArray = expect(label, "array")

internal fun JsonValue.asString(label: String): String = expect<JsonString>(label, "string").value

internal inline fun <T : Enum<T>> JsonValue.asEnum(label: String, entries: Array<T>, wireValue: (T) -> String): T {
    val raw = asString(label)
    return entries.firstOrNull { wireValue(it) == raw }
        ?: throw ProtocolDecodeException("Unknown $label: $raw")
}

internal fun JsonValue.asBoolean(label: String): Boolean = expect<JsonBool>(label, "boolean").value

internal fun JsonValue.asDouble(label: String): Double = expect<JsonNumber>(label, "number").toDouble()

private inline fun <T> JsonNumber.exact(label: String, bits: Int, convert: JsonNumber.() -> T): T =
    try {
        convert()
    } catch (e: ArithmeticException) {
        throw ProtocolDecodeException("Expected $bits-bit integer for $label, got $raw", e)
    }

internal fun JsonValue.asInt(label: String): Int =
    expect<JsonNumber>(label, "integer").exact(label, 32) { toInt() }

internal fun JsonValue.asLong(label: String): Long =
    expect<JsonNumber>(label, "int64").exact(label, 64) { toLong() }

internal fun strictObject(value: JsonValue, label: String, keys: Set<String>): JsonObject {
    val obj = value.asObject(label)
    if (!keys.containsAll(obj.entries.keys)) {
        throw ProtocolDecodeException("Unexpected field in $label")
    }
    return obj
}

internal fun requireLiteral(obj: JsonObject, owner: String, key: String, expected: String) {
    val actual = obj.require(key, owner).asString("$owner.$key")
    if (actual != expected) {
        throw ProtocolDecodeException("Expected $owner.$key == '$expected', got '$actual'")
    }
}
