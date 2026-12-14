package io.github.mimichunterz.mobileuse.core

import android.app.Application
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.JsonCodec
import io.github.mimichunterz.mobileuse.protocol.JsonValue
import io.github.mimichunterz.mobileuse.protocol.ModuleDescriptor
import io.github.mimichunterz.mobileuse.protocol.RpcError
import io.github.mimichunterz.mobileuse.protocol.RpcErrorResponse
import io.github.mimichunterz.mobileuse.protocol.RpcRequest
import io.github.mimichunterz.mobileuse.protocol.RpcResponse
import io.github.mimichunterz.mobileuse.protocol.RpcSuccessResponse
import java.nio.charset.StandardCharsets
import java.util.concurrent.ConcurrentHashMap

/**
 * @param providers NodeProviders for UI frameworks embedded in the View tree, highest priority first.
 * @param adapters NodeAdapters describing specific component types through their public API.
 */
class MobileUseContext(
    val application: Application,
    val registry: NodeRegistry,
    val foregroundTracker: ForegroundTracker,
    val providers: List<NodeProvider>,
    val adapters: List<NodeAdapter<*>>,
)

class RpcRouter {
    private val modules = LinkedHashMap<String, MobileUseModule>()
    private val activeRequests = ConcurrentHashMap<String, RequestCancellation>()

    fun register(module: MobileUseModule, context: MobileUseContext) {
        modules[module.name] = module
        module.onAttach(context)
    }

    fun descriptors(): List<ModuleDescriptor> =
        modules.values.map { ModuleDescriptor(it.name, it.version, it.methods) }

    fun cancel(requestId: String) {
        activeRequests.remove(requestId)?.cancel()
    }

    fun cancelAll() {
        for (entry in activeRequests.values) {
            entry.cancel()
        }
        activeRequests.clear()
    }

    fun dispatch(request: RpcRequest): RpcResponse =
        execute(
            request = request,
            onError = { it },
        ) { module, methodName, params, cancellation ->
            RpcSuccessResponse(id = request.id, result = module.handle(methodName, params, cancellation))
        }

    fun dispatchEncoded(request: RpcRequest): ByteArray =
        execute(
            request = request,
            onError = ::encodeResponse,
        ) { module, methodName, params, cancellation ->
            module.handleStream(request.id, methodName, params, cancellation)
                ?: encodeResponse(
                    RpcSuccessResponse(id = request.id, result = module.handle(methodName, params, cancellation)),
                )
        }

    private fun <T> execute(
        request: RpcRequest,
        onError: (RpcErrorResponse) -> T,
        invoke: (MobileUseModule, String, Map<String, JsonValue>, RequestCancellation) -> T,
    ): T {
        val dot = request.method.indexOf('.')
        if (dot <= 0 || dot == request.method.lastIndex) {
            return onError(
                RpcErrorResponse(
                    id = request.id,
                    error = RpcError(
                        code = ErrorCode.UNSUPPORTED,
                        message = "Invalid method name '${request.method}': expected <module>.<method>",
                    ),
                ),
            )
        }

        val moduleName = request.method.substring(0, dot)
        val methodName = request.method.substring(dot + 1)
        val module = modules[moduleName]
            ?: return onError(
                RpcErrorResponse(
                    id = request.id,
                    error = RpcError(
                        code = ErrorCode.UNSUPPORTED,
                        message = "Module '$moduleName' is not registered",
                    ),
                ),
            )

        if (methodName !in module.methods) {
            return onError(
                RpcErrorResponse(
                    id = request.id,
                    error = RpcError(
                        code = ErrorCode.UNSUPPORTED,
                        message = "Method '${request.method}' is not declared by module '$moduleName'",
                    ),
                ),
            )
        }

        val timeoutMs = request.timeoutMs?.toLong() ?: RequestCancellation.DEFAULT_TIMEOUT_MS
        if (timeoutMs <= 0L) {
            return onError(
                RpcErrorResponse(
                    id = request.id,
                    error = RpcError(
                        code = ErrorCode.INVALID_ARGS,
                        message = "Invalid timeoutMs: $timeoutMs",
                    ),
                ),
            )
        }

        val cancellation = RequestCancellation(timeoutMs)
        activeRequests[request.id] = cancellation
        return try {
            invoke(module, methodName, request.params ?: emptyMap(), cancellation)
        } catch (e: MobileUseException) {
            onError(
                RpcErrorResponse(
                    id = request.id,
                    error = RpcError(code = e.code, message = e.message, data = e.data),
                ),
            )
        } catch (t: Throwable) {
            onError(
                RpcErrorResponse(
                    id = request.id,
                    error = RpcError(
                        code = ErrorCode.INTERNAL,
                        message = t.message ?: t::class.java.simpleName,
                    ),
                ),
            )
        } finally {
            activeRequests.remove(request.id, cancellation)
        }
    }

    private fun encodeResponse(response: RpcResponse): ByteArray =
        JsonCodec.stringify(response.toJson()).toByteArray(StandardCharsets.UTF_8)

    fun detachAll() {
        cancelAll()
        for (module in modules.values) {
            module.onDetach()
        }
        modules.clear()
    }
}
