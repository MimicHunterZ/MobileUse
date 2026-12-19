package io.github.mimichunterz.mobileuse.core

import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.JsonValue
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext

class MobileUseException(
    val code: ErrorCode,
    override val message: String,
    val data: Map<String, JsonValue>? = null,
) : RuntimeException(message)

suspend fun currentCallerActive(): () -> Boolean {
    val context = currentCoroutineContext()
    val job = context[Job]
    val nodes = context[SessionNodes]
    return { job?.isActive != false && (nodes == null || nodes.registry != null) }
}

fun ensureRequestActive(isActive: () -> Boolean) {
    if (!isActive()) {
        throw MobileUseException(ErrorCode.TIMEOUT, "Request cancelled")
    }
}

interface MobileUseModule {
    val name: String
    val version: Int
    val methods: List<String>

    fun onAttach(context: MobileUseContext) {}
    fun onDetach() {}

    suspend fun handle(
        method: String,
        params: Map<String, JsonValue>,
    ): JsonValue

    suspend fun handleStream(
        requestId: String,
        method: String,
        params: Map<String, JsonValue>,
    ): ByteArray? = null
}
