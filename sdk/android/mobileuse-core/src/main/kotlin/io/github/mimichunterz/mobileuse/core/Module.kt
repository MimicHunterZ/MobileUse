package io.github.mimichunterz.mobileuse.core

import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.JsonValue
import java.util.concurrent.atomic.AtomicBoolean

public class MobileUseException(
    public val code: ErrorCode,
    override val message: String,
    public val data: Map<String, JsonValue>? = null,
) : RuntimeException(message)

public class RequestCancellation {
    private val cancelled = AtomicBoolean(false)

    public val isCancelled: Boolean
        get() = cancelled.get()

    public fun cancel() {
        cancelled.set(true)
    }
}

public interface MobileUseModule {
    public val name: String
    public val version: Int
    public val methods: List<String>

    public fun onAttach(context: MobileUseContext) {}
    public fun onDetach() {}

    public fun handle(
        method: String,
        params: Map<String, JsonValue>,
        cancellation: RequestCancellation,
    ): JsonValue
}
