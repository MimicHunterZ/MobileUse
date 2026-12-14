package io.github.mimichunterz.mobileuse.core

import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.JsonValue
import java.util.concurrent.atomic.AtomicBoolean

class MobileUseException(
    val code: ErrorCode,
    override val message: String,
    val data: Map<String, JsonValue>? = null,
) : RuntimeException(message)

class RequestCancellation {
    private val cancelled = AtomicBoolean(false)

    val isCancelled: Boolean
        get() = cancelled.get()

    fun cancel() {
        cancelled.set(true)
    }
}

interface MobileUseModule {
    val name: String
    val version: Int
    val methods: List<String>

    fun onAttach(context: MobileUseContext) {}
    fun onDetach() {}

    fun handle(
        method: String,
        params: Map<String, JsonValue>,
        cancellation: RequestCancellation,
    ): JsonValue

    fun handleStream(
        requestId: String,
        method: String,
        params: Map<String, JsonValue>,
        cancellation: RequestCancellation,
    ): ByteArray? = null
}
