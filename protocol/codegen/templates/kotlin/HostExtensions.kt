public sealed interface ExtValue {
    public object Null : ExtValue {
        override fun toString(): kotlin.String = "Null"
    }
    public data class Bool(public val value: Boolean) : ExtValue
    public data class Int(public val value: Long) : ExtValue
    public data class Double(public val value: kotlin.Double) : ExtValue {
        init {
            require(value.isFinite()) { "ExtValue.Double must be finite: $value" }
        }
    }
    public data class String(public val value: kotlin.String) : ExtValue
    public data class Array(public val items: List<ExtValue>) : ExtValue
    public data class Object(public val entries: Map<kotlin.String, ExtValue>) : ExtValue
}

public class HostExtensions private constructor(
    public val entries: Map<String, ExtValue>,
) {
    public fun isEmpty(): Boolean = entries.isEmpty()

    override fun equals(other: Any?): Boolean =
        this === other || (other is HostExtensions && entries == other.entries)

    override fun hashCode(): Int = entries.hashCode()

    override fun toString(): String = "HostExtensions($entries)"

    public class Builder {
        private val map = LinkedHashMap<String, ExtValue>()

        public fun put(key: String, value: ExtValue): Builder {
            map[key] = value
            return this
        }

        public fun put(key: String, value: String): Builder = put(key, ExtValue.String(value))

        public fun put(key: String, value: Boolean): Builder = put(key, ExtValue.Bool(value))

        public fun put(key: String, value: Int): Builder = put(key, ExtValue.Int(value.toLong()))

        public fun put(key: String, value: Long): Builder = put(key, ExtValue.Int(value))

        public fun put(key: String, value: Double): Builder = put(key, ExtValue.Double(value))

        public fun putNull(key: String): Builder = put(key, ExtValue.Null)

        public fun putArray(key: String, items: List<ExtValue>): Builder =
            put(key, ExtValue.Array(java.util.Collections.unmodifiableList(ArrayList(items))))

        public fun putObject(key: String, block: Builder.() -> Unit): Builder =
            put(key, ExtValue.Object(Builder().apply(block).toUnmodifiableEntries()))

        public fun isEmpty(): Boolean = map.isEmpty()

        private fun toUnmodifiableEntries(): Map<String, ExtValue> =
            java.util.Collections.unmodifiableMap(LinkedHashMap(map))

        public fun build(): HostExtensions = HostExtensions(toUnmodifiableEntries())

        public fun buildOrNull(): HostExtensions? = if (map.isEmpty()) null else build()
    }

    public companion object {
        public val EMPTY: HostExtensions = HostExtensions(emptyMap())

        public fun build(block: Builder.() -> Unit): HostExtensions =
            Builder().apply(block).build()

        public fun buildOrNull(block: Builder.() -> Unit): HostExtensions? =
            Builder().apply(block).buildOrNull()
    }
}
