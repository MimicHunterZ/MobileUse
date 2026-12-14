package io.github.mimichunterz.mobileuse.core

import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.JsonValue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

class MobileUseException(
    val code: ErrorCode,
    override val message: String,
    val data: Map<String, JsonValue>? = null,
) : RuntimeException(message)

class RequestCancellation internal constructor(
    val timeoutMs: Long,
    private val clockNanos: () -> Long,
) {
    constructor(timeoutMs: Long = DEFAULT_TIMEOUT_MS) : this(timeoutMs, System::nanoTime)

    private val cancelled = AtomicBoolean(false)
    private val deadlineNanos: Long

    init {
        require(timeoutMs > 0L) { "timeoutMs must be positive: $timeoutMs" }
        deadlineNanos = clockNanos() + TimeUnit.MILLISECONDS.toNanos(timeoutMs)
    }

    val isExpired: Boolean
        get() = deadlineNanos - clockNanos() <= 0L

    val isCancelled: Boolean
        get() = cancelled.get() || isExpired

    fun cancel() {
        cancelled.set(true)
    }

    fun remainingMs(): Long {
        if (cancelled.get()) {
            throw MobileUseException(ErrorCode.TIMEOUT, "Request cancelled")
        }
        val remainingNanos = deadlineNanos - clockNanos()
        if (remainingNanos <= 0L) {
            throw MobileUseException(ErrorCode.TIMEOUT, "Capture timed out")
        }
        return maxOf(1L, TimeUnit.NANOSECONDS.toMillis(remainingNanos))
    }

    fun nextPollMs(): Long = minOf(remainingMs(), POLL_INTERVAL_MS)

    fun checkActive() {
        remainingMs()
    }

    companion object {
        private const val POLL_INTERVAL_MS = 25L
        const val DEFAULT_TIMEOUT_MS: Long = 10_000L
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
