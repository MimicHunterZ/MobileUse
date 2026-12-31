package io.github.mimichunterz.mobileuse.transport

internal class JsonStreamWriter internal constructor(
    initialCapacity: Int,
    private val checkCancelled: (() -> Unit)?,
) {
    private var buffer = ByteArray(maxOf(64, initialCapacity))
    private var size = 0
    private val numberScratch = ByteArray(20)

    internal fun toByteArray(): ByteArray = buffer.copyOf(size)

    internal fun raw(ascii: String) {
        val len = ascii.length
        ensureCapacity(len)
        var pos = size
        for (i in 0 until len) {
            buffer[pos++] = ascii[i].code.toByte()
        }
        size = pos
    }

    internal fun byte(b: Int) {
        ensureCapacity(1)
        buffer[size++] = b.toByte()
    }

    // Generated callers are at an object boundary. No complete JSON value ends with an opening brace.
    internal fun key(prefix: String) {
        if (buffer[size - 1] != 0x7B.toByte()) byte(0x2C)
        raw(prefix)
    }

    internal inline fun <T : Any> optional(prefix: String, value: T?, write: (T) -> Unit) {
        if (value == null) return
        key(prefix)
        write(value)
    }

    internal inline fun <T> array(items: List<T>, write: (T) -> Unit) {
        byte(0x5B)
        for (i in items.indices) {
            if (i > 0) byte(0x2C)
            write(items[i])
        }
        byte(0x5D)
    }

    internal inline fun <T> jsonObject(
        entries: Map<String, T>,
        escapeUnpaired: Boolean,
        write: (T) -> Unit,
    ) {
        byte(0x7B)
        var first = true
        for ((key, item) in entries) {
            if (!first) byte(0x2C)
            first = false
            string(key, escapeUnpaired)
            byte(0x3A)
            write(item)
        }
        byte(0x7D)
    }

    internal fun bool(value: Boolean) {
        if (value) raw("true") else raw("false")
    }

    internal fun int(value: Int) {
        long(value.toLong())
    }

    internal fun long(value: Long) {
        if (value == 0L) {
            byte(0x30)
            return
        }
        if (value == Long.MIN_VALUE) {
            raw("-9223372036854775808")
            return
        }
        var n = value
        if (n < 0L) {
            byte(0x2D)
            n = -n
        }
        var idx = 20
        while (n > 0L) {
            numberScratch[--idx] = (0x30 + (n % 10L).toInt()).toByte()
            n /= 10L
        }
        val count = 20 - idx
        ensureCapacity(count)
        System.arraycopy(numberScratch, idx, buffer, size, count)
        size += count
    }

    internal fun double(value: Double) {
        require(value.isFinite()) { "JSON numbers must be finite: $value" }
        if (value == 0.0) {
            byte(0x30)
            return
        }
        if (value % 1.0 == 0.0 && value >= -9_007_199_254_740_992.0 && value <= 9_007_199_254_740_992.0) {
            long(value.toLong())
            return
        }
        raw(value.toString())
    }

    internal fun string(value: String) = string(value, escapeUnpaired = false)

    private fun string(value: String, escapeUnpaired: Boolean) {
        byte(0x22)
        val len = value.length
        var i = 0
        while (i < len) {
            val ch = value[i]
            val code = ch.code
            if (code < 0x80) {
                if (code < 0x20 || ch == '"' || ch == '\\') {
                    when (ch) {
                        '"' -> raw("\\\"")
                        '\\' -> raw("\\\\")
                        '\b' -> raw("\\b")
                        '\u000C' -> raw("\\f")
                        '\n' -> raw("\\n")
                        '\r' -> raw("\\r")
                        '\t' -> raw("\\t")
                        else -> {
                            raw("\\u00")
                            byte(hexDigit(code ushr 4))
                            byte(hexDigit(code and 0x0F))
                        }
                    }
                } else {
                    byte(code)
                }
                i++
            } else {
                val start = i
                while (i < len && value[i].code >= 0x80) {
                    if (escapeUnpaired && value[i].isSurrogate()) {
                        if (value.codePointAt(i) <= 0xFFFF) break
                        i++
                    }
                    i++
                }
                // RPC preserves lone UTF-16 units. Tree streaming uses UTF-8 replacement.
                if (start == i) {
                    raw("\\u")
                    raw(code.toString(16))
                    i++
                    continue
                }
                val utf8 = value.encodeToByteArray(start, i)
                ensureCapacity(utf8.size)
                System.arraycopy(utf8, 0, buffer, size, utf8.size)
                size += utf8.size
            }
        }
        byte(0x22)
    }

    internal fun jsonValue(value: JsonValue) = jsonValue(value, escapeUnpaired = false)

    internal fun jsonValue(root: JsonValue, escapeUnpaired: Boolean) {
        DeepRecursiveFunction<JsonValue, Unit> { value ->
            when (value) {
                JsonNull -> raw("null")
                is JsonBool -> bool(value.value)
                is JsonNumber -> raw(value.raw)
                is JsonString -> string(value.value, escapeUnpaired)
                is JsonArray -> array(value.items) { callRecursive(it) }
                is JsonObject -> jsonObject(value.entries, escapeUnpaired) { callRecursive(it) }
            }
        }(root)
    }

    internal fun jsonObject(entries: Map<String, JsonValue>) = jsonValue(JsonObject(entries))

    // Iterative traversal avoids exhausting the call stack on deeply nested UI trees.
    internal fun <Node> writeForest(
        nodes: List<Node>,
        children: (Node) -> List<Node>?,
        childrenPrefix: String,
        writeHeader: (Node, JsonStreamWriter) -> Unit,
    ) {
        val stack = ArrayList<Pair<List<Node>, Int>>(32)
        stack.add(nodes to 0)
        byte(0x5B)
        while (stack.isNotEmpty()) {
            checkCancelled?.invoke()
            val topIdx = stack.lastIndex
            val (siblings, index) = stack[topIdx]
            if (index >= siblings.size) {
                stack.removeAt(topIdx)
                byte(0x5D)
                if (stack.isNotEmpty()) byte(0x7D)
                continue
            }
            if (index > 0) byte(0x2C)
            stack[topIdx] = siblings to (index + 1)
            val node = siblings[index]
            writeHeader(node, this)
            val nested = children(node)
            if (nested != null) {
                raw(childrenPrefix)
                stack.add(nested to 0)
            } else {
                byte(0x7D)
            }
        }
    }

    private fun ensureCapacity(extra: Int) {
        require(extra >= 0) { "Negative capacity increment: $extra" }
        val required = size + extra
        if (required < 0 || required > MAX_ARRAY_SIZE) {
            throw OutOfMemoryError("JsonStreamWriter buffer overflow: required=$required")
        }
        if (required <= buffer.size) return
        var nextSize = buffer.size
        while (nextSize < required) {
            nextSize = if (nextSize > MAX_ARRAY_SIZE ushr 1) MAX_ARRAY_SIZE else nextSize shl 1
        }
        buffer = buffer.copyOf(nextSize)
    }

    private companion object {
        private const val MAX_ARRAY_SIZE = Int.MAX_VALUE - 8

        private fun hexDigit(nibble: Int): Int =
            if (nibble < 10) 0x30 + nibble else 0x57 + nibble
    }
}
