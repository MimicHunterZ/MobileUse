package io.github.mimichunterz.mobileuse.core

import android.app.Application
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.JsonValue
import io.github.mimichunterz.mobileuse.protocol.ModuleDescriptor
import io.github.mimichunterz.mobileuse.protocol.RpcError
import io.github.mimichunterz.mobileuse.protocol.RpcErrorResponse
import io.github.mimichunterz.mobileuse.protocol.RpcRequest
import io.github.mimichunterz.mobileuse.protocol.RpcResponse
import io.github.mimichunterz.mobileuse.protocol.RpcSuccessResponse
import java.util.concurrent.ConcurrentHashMap

/**
 * @param providers NodeProviders for UI frameworks embedded in the View tree, highest priority first.
 * @param adapters NodeAdapters describing specific component types through their public API.
 */
public class MobileUseContext(
    public val application: Application,
    public val registry: NodeRegistry,
    public val foregroundTracker: ForegroundTracker,
    public val providers: List<NodeProvider>,
    public val adapters: List<NodeAdapter<*>>,
)

public class RpcRouter {
    private val modules = LinkedHashMap<String, MobileUseModule>()
    private val activeRequests = ConcurrentHashMap<String, RequestCancellation>()

    public fun register(module: MobileUseModule, context: MobileUseContext) {
        modules[module.name] = module
        module.onAttach(context)
    }

    public fun descriptors(): List<ModuleDescriptor> =
        modules.values.map { ModuleDescriptor(it.name, it.version, it.methods) }

    public fun cancel(requestId: String) {
        activeRequests.remove(requestId)?.cancel()
    }

    public fun cancelAll() {
        for (entry in activeRequests.values) {
            entry.cancel()
        }
        activeRequests.clear()
    }

    public fun dispatch(request: RpcRequest): RpcResponse {
        val dot = request.method.indexOf('.')
        if (dot <= 0 || dot == request.method.lastIndex) {
            return RpcErrorResponse(
                id = request.id,
                error = RpcError(
                    code = ErrorCode.UNSUPPORTED,
                    message = "Invalid method name '${request.method}': expected <module>.<method>",
                ),
            )
        }

        val moduleName = request.method.substring(0, dot)
        val methodName = request.method.substring(dot + 1)
        val module = modules[moduleName]
            ?: return RpcErrorResponse(
                id = request.id,
                error = RpcError(
                    code = ErrorCode.UNSUPPORTED,
                    message = "Module '$moduleName' is not registered",
                ),
            )

        if (methodName !in module.methods) {
            return RpcErrorResponse(
                id = request.id,
                error = RpcError(
                    code = ErrorCode.UNSUPPORTED,
                    message = "Method '${request.method}' is not declared by module '$moduleName'",
                ),
            )
        }

        val cancellation = RequestCancellation()
        activeRequests[request.id] = cancellation
        return try {
            val result: JsonValue = module.handle(methodName, request.params ?: emptyMap(), cancellation)
            RpcSuccessResponse(id = request.id, result = result)
        } catch (e: MobileUseException) {
            RpcErrorResponse(
                id = request.id,
                error = RpcError(code = e.code, message = e.message, data = e.data),
            )
        } catch (t: Throwable) {
            RpcErrorResponse(
                id = request.id,
                error = RpcError(
                    code = ErrorCode.INTERNAL,
                    message = t.message ?: t::class.java.simpleName,
                ),
            )
        } finally {
            activeRequests.remove(request.id, cancellation)
        }
    }

    public fun detachAll() {
        cancelAll()
        for (module in modules.values) {
            module.onDetach()
        }
        modules.clear()
    }
}
