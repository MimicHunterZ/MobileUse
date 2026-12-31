export const snippetPackage = "io.github.mimichunterz.mobileuse.eval";

// Snippet imports and aliases must not change the types used by the helpers.
export const evalHelpersSource = `package ${snippetPackage}

import android.app.Application
import android.os.Handler
import android.os.Looper
import java.lang.reflect.Array as JArray
import java.lang.reflect.Field
import java.lang.reflect.InvocationTargetException
import java.lang.reflect.Method
import java.lang.reflect.Modifier
import java.util.IdentityHashMap
import kotlin.coroutines.Continuation
import kotlin.coroutines.intrinsics.suspendCoroutineUninterceptedOrReturn
import kotlin.coroutines.suspendCoroutine

internal class EvalScope(
    val app: Application,
    val self: Any?,
) {
    fun clazz(name: String): Class<*> = app.classLoader.loadClass(name)

    fun prop(target: Any, path: String): Any? =
        withProperty(target, path, ::readSegment)

    fun setProp(target: Any, path: String, value: Any?) {
        withProperty(target, path) { owner, name -> writeSegment(owner, name, value) }
    }

    fun call(target: Any, name: String, vararg args: Any?): Any? {
        val method = resolveMethod(target.javaClass, name, args, CallKind.INSTANCE)
        return invokeMethod(target, method, args)
    }

    fun call(target: Any?, method: Method, vararg args: Any?): Any? =
        invokeMethod(target, method, args)

    fun callStatic(className: String, name: String, vararg args: Any?): Any? =
        callStatic(clazz(className), name, *args)

    fun callStatic(type: Class<*>, name: String, vararg args: Any?): Any? {
        val method = resolveMethod(type, name, args, CallKind.STATIC)
        return invokeMethod(null, method, args)
    }

    suspend fun callSuspend(target: Any, name: String, vararg args: Any?): Any? {
        val method = resolveMethod(target.javaClass, name, args, CallKind.SUSPEND)
        return callSuspend(target, method, *args)
    }

    suspend fun callSuspend(target: Any?, method: Method, vararg args: Any?): Any? {
        require(method.isSuspendMethod()) {
            "Expected a Kotlin suspend method: $method"
        }
        method.isAccessible = true
        return suspendCoroutineUninterceptedOrReturn<Any?> { continuation ->
            try {
                method.invoke(target, *args, continuation)
            } catch (failure: InvocationTargetException) {
                throw failure.targetException ?: failure
            }
        }
    }

    fun inspect(target: Any?, depth: Int = 1): Map<String, Any?> {
        if (target == null) return linkedMapOf("type" to "null")
        return Inspector().inspect(target, depth.coerceAtLeast(0))
    }

    fun methods(target: Any, filter: String = ""): List<String> {
        val type = if (target is Class<*>) target else target.javaClass
        return collectMethods(type)
            .filter { method ->
                (type == Any::class.java || method.declaringClass != Any::class.java) &&
                    (filter.isEmpty() || method.name.contains(filter, ignoreCase = true))
            }
            .map { formatMethodSignature(it, includeStaticPrefix = true) }
            .sorted()
    }

    suspend fun <T> onMain(block: () -> T): T {
        val mainLooper = Looper.getMainLooper()
        if (Looper.myLooper() === mainLooper) return block()
        return suspendCoroutine { continuation ->
            val posted = Handler(mainLooper).post {
                continuation.resumeWith(runCatching(block))
            }
            if (!posted) {
                continuation.resumeWith(
                    Result.failure(IllegalStateException("Failed to post block to main Looper")),
                )
            }
        }
    }

    suspend fun <T> onWorker(block: () -> T): T {
        if (Looper.myLooper() !== Looper.getMainLooper()) return block()
        return suspendCoroutine { continuation ->
            val thread = Thread(
                { continuation.resumeWith(runCatching(block)) },
                "mobileuse-eval-worker",
            )
            thread.isDaemon = true
            thread.start()
        }
    }

    // EvalModule hides EvalScope and its nested classes from snippet failure traces.
    private class Inspector {
        private val path = IdentityHashMap<Any, Boolean>()

        private inline fun <T> visit(target: Any, read: () -> T): T {
            path[target] = true
            return try {
                read()
            } finally {
                path.remove(target)
            }
        }

        fun inspect(target: Any, depth: Int): Map<String, Any?> = visit(target) {
            val fields = LinkedHashMap<String, Any?>()
            for (owner in hierarchy(target.javaClass)) {
                if (owner.name in INSPECT_STOP_CLASSES) break
                for (field in owner.declaredFields) {
                    if (Modifier.isStatic(field.modifiers) || field.isSynthetic) continue
                    val key = if (field.name in fields) "\${owner.simpleName}.\${field.name}" else field.name
                    fields[key] = runCatching {
                        field.isAccessible = true
                        field.get(target)
                    }.fold(
                        onSuccess = { preview(it, depth - 1) },
                        onFailure = { "<error: \${it.javaClass.simpleName}>" },
                    )
                }
            }
            linkedMapOf("type" to target.javaClass.name, "fields" to fields)
        }

        private fun preview(value: Any?, depth: Int): Any? = when (value) {
            null, is Boolean, is Byte, is Short, is Int, is Long, is Float, is Double, is Char, is String -> value
            is Enum<*> -> "\${value.javaClass.simpleName}.\${value.name}"
            is Class<*> -> value.name
            is Collection<*> -> container(value, depth, { value.size }) { size ->
                val items = ArrayList<Any?>()
                for (item in value) {
                    if (items.size == MAX_INSPECT_COLLECTION_ITEMS) {
                        items.add("... (+\${size - items.size} more)")
                        break
                    }
                    items.add(preview(item, depth - 1))
                }
                items
            }
            is Map<*, *> -> container(value, depth, { value.size }) { size ->
                val entries = LinkedHashMap<String, Any?>()
                var count = 0
                for ((key, item) in value.entries) {
                    if (count == MAX_INSPECT_COLLECTION_ITEMS) {
                        entries["..."] = "+\${size - count} more"
                        break
                    }
                    entries[safeKeyPreview(key)] = preview(item, depth - 1)
                    count++
                }
                entries
            }
            else -> when {
                value.javaClass.isArray -> array(value, depth)
                depth <= 0 -> "<\${value.javaClass.name}>"
                value in path -> "<cycle \${value.javaClass.name}>"
                else -> inspect(value, depth)
            }
        }

        // An app-defined collection may fail even while reporting its size or iterating.
        private inline fun container(
            value: Any,
            depth: Int,
            readSize: () -> Int,
            readItems: (Int) -> Any,
        ): Any {
            val size = runCatching(readSize).getOrNull()
            val name = simpleTypeName(value.javaClass)
            if (depth <= 0 || size == null) return "$name(size=\${size ?: "?"})"
            if (value in path) return "<cycle $name>"
            return visit(value) {
                runCatching { readItems(size) }.getOrElse { "$name(size=$size)" }
            }
        }

        private fun array(value: Any, depth: Int): Any {
            val length = JArray.getLength(value)
            val name = simpleTypeName(value.javaClass)
            if (depth <= 0) return "$name(size=$length)"
            if (value in path) return "<cycle $name>"
            return visit(value) {
                val limit = minOf(length, MAX_INSPECT_COLLECTION_ITEMS)
                val items = MutableList(limit) { preview(JArray.get(value, it), depth - 1) }
                if (length > limit) items.add("... (+\${length - limit} more)")
                items
            }
        }
    }
}

private data class MethodKey(
    val isStatic: Boolean,
    val name: String,
    val params: List<Class<*>>,
)

private enum class CallKind(val label: String) {
    INSTANCE("method"),
    STATIC("static method"),
    SUSPEND("suspend method"),
    SETTER("setter"),
}

private val INSPECT_STOP_CLASSES = setOf(
    "java.lang.Object",
    "android.view.View",
    "android.view.ViewGroup",
    "android.content.Context",
    "android.content.ContextWrapper",
    "android.app.Activity",
    "android.app.Application",
    "android.app.Dialog",
    "android.app.Service",
    "android.app.Fragment",
    "android.graphics.drawable.Drawable",
    "androidx.fragment.app.Fragment",
    "androidx.activity.ComponentActivity",
    "androidx.lifecycle.ViewModel",
)

private const val MAX_DIAGNOSTIC_CANDIDATES = 20
private const val MAX_INSPECT_COLLECTION_ITEMS = 20

private inline fun <T> withProperty(target: Any, path: String, access: (Any, String) -> T): T {
    require(path.isNotEmpty()) { "Property path must not be empty" }
    val segments = path.split('.')
    require(segments.none { it.isEmpty() }) { "Invalid property path: '$path'" }
    var owner = target
    for (index in 0 until segments.lastIndex) {
        owner = readSegment(owner, segments[index]) ?: run {
            val prefix = segments.subList(0, index + 1).joinToString(".")
            throw NullPointerException("Property '$prefix' is null while resolving '$path'")
        }
    }
    return access(owner, segments.last())
}

private fun capitalizeSegment(segment: String): String =
    segment.replaceFirstChar { it.uppercaseChar() }

private fun isBooleanIsName(segment: String): Boolean =
    segment.length > 2 && segment.startsWith("is") && segment[2].isUpperCase()

private fun isInternalVariant(methodName: String, baseName: String): Boolean {
    if (!methodName.startsWith(baseName)) return false
    if (methodName.length <= baseName.length + 1) return false
    if (methodName[baseName.length] != '$') return false
    return methodName.indexOf('$', baseName.length + 1) < 0
}

private fun readSegment(target: Any, segment: String): Any? {
    val type = target.javaClass
    val zeroArgMethods = collectMethods(type, CallKind.INSTANCE).filter { it.parameterTypes.isEmpty() }
    val cap = capitalizeSegment(segment)
    val exactNames = if (isBooleanIsName(segment)) {
        listOf("get$cap", segment)
    } else {
        listOf("get$cap", "is$cap")
    }

    for (name in exactNames) {
        val match = zeroArgMethods.firstOrNull { it.name == name }
        if (match != null) return invokeMethod(target, match, emptyArray())
    }

    val internalBases = listOf("get$cap", "is$cap", segment)
    // Zero-argument instance methods have already been deduplicated by name.
    val internalMatches = zeroArgMethods.filter { method ->
        internalBases.any { isInternalVariant(method.name, it) }
    }
    if (internalMatches.size > 1) {
        val list = internalMatches.joinToString(", ") { formatMethodSignature(it) }
        throw IllegalArgumentException("Ambiguous internal getter for '$segment' on \${type.name}: $list")
    }
    internalMatches.singleOrNull()?.let { return invokeMethod(target, it, emptyArray()) }

    val field = requireField(type, segment, writableOnly = false)
    field.isAccessible = true
    return field.get(target)
}

private fun writeSegment(target: Any, leaf: String, value: Any?) {
    val type = target.javaClass
    val cap = capitalizeSegment(leaf)
    val exactNames = if (isBooleanIsName(leaf)) {
        listOf("set$cap", "set\${leaf.substring(2)}")
    } else {
        listOf("set$cap")
    }

    val setters = collectMethods(type, CallKind.SETTER)
        .filter { it.parameterTypes.size == 1 }
        .named(exactNames)
    if (setters.isNotEmpty()) {
        val args = arrayOf(value)
        val method = selectBestOverload(type, exactNames.first(), setters, args, CallKind.SETTER)
        invokeMethod(target, method, args)
        return
    }

    val field = requireField(type, leaf, writableOnly = true)
    if (scoreArgument(field.type, value) == 0) {
        throw IllegalArgumentException(
            "Cannot assign \${describeArg(value)} to field '\${field.name}: \${simpleTypeName(field.type)}' on \${type.name}",
        )
    }
    field.isAccessible = true
    field.set(target, value)
}

private fun hierarchy(type: Class<*>) = generateSequence<Class<*>>(type) { it.superclass }

private fun requireField(type: Class<*>, name: String, writableOnly: Boolean): Field {
    for (owner in hierarchy(type)) {
        for (field in owner.declaredFields) {
            if (field.name == name && !Modifier.isStatic(field.modifiers)) return field
        }
    }
    val summary = summarizeProperties(type, name, writableOnly)
    val suffix = if (summary.isNotEmpty()) ". Available: $summary" else ""
    throw NoSuchFieldException("Property '$name' not found on \${type.name}$suffix")
}

private fun collectMethods(type: Class<*>, kind: CallKind? = null): Collection<Method> {
    val methods = LinkedHashMap<MethodKey, Method>()
    val visitedInterfaces = HashSet<Class<*>>()
    fun visit(owner: Class<*>) {
        for (method in owner.declaredMethods) {
            if (method.isBridge || method.isSynthetic) continue
            val isStatic = Modifier.isStatic(method.modifiers)
            if (kind != null && isStatic != (kind == CallKind.STATIC)) continue
            val key = MethodKey(isStatic, method.name, method.parameterTypes.toList())
            methods.putIfAbsent(key, method)
        }
        for (iface in owner.interfaces) {
            if (visitedInterfaces.add(iface)) visit(iface)
        }
    }
    for (owner in hierarchy(type)) visit(owner)
    return methods.values
}

private fun Collection<Method>.named(names: List<String>): List<Method> =
    filter { it.name in names }.ifEmpty {
        filter { method -> names.any { isInternalVariant(method.name, it) } }
    }

private fun Method.isSuspendMethod(): Boolean =
    returnType == Any::class.java && parameterTypes.lastOrNull() == Continuation::class.java

private fun resolveMethod(
    type: Class<*>,
    name: String,
    args: Array<out Any?>,
    kind: CallKind,
): Method {
    val named = collectMethods(type, kind).named(listOf(name))
    if (named.isEmpty()) {
        throw NoSuchMethodException("No \${kind.label} named '$name' on \${type.name}")
    }
    return selectBestOverload(type, name, named, args, kind)
}

private class ScoredMethod(
    val method: Method,
    val params: Array<Class<*>>,
    val scores: IntArray,
) {
    fun dominates(other: ScoredMethod): Boolean {
        var better = false
        for (i in scores.indices) {
            val result = when {
                scores[i] != other.scores[i] -> scores[i].compareTo(other.scores[i])
                scores[i] != 1 || params[i] == other.params[i] -> 0
                other.params[i].isAssignableFrom(params[i]) -> 1
                params[i].isAssignableFrom(other.params[i]) -> -1
                else -> 0
            }
            if (result < 0) return false
            if (result > 0) better = true
        }
        return better
    }
}

private fun selectBestOverload(
    type: Class<*>,
    name: String,
    named: List<Method>,
    args: Array<out Any?>,
    kind: CallKind,
): Method {
    val suspendCall = kind == CallKind.SUSPEND
    val arity = if (suspendCall) args.size + 1 else args.size
    val scored = named.mapNotNull { method ->
        val params = method.parameterTypes
        if (params.size != arity || (suspendCall && !method.isSuspendMethod())) return@mapNotNull null
        val scores = IntArray(args.size)
        for (i in args.indices) {
            scores[i] = scoreArgument(params[i], args[i])
            if (scores[i] == 0) return@mapNotNull null
        }
        ScoredMethod(method, params, scores)
    }
    if (scored.size == 1) return scored.single().method
    scored.singleOrNull { candidate ->
        scored.all { other -> candidate === other || candidate.dominates(other) }
    }?.let { return it.method }

    val argList = args.joinToString(", ", transform = ::describeArg)
    val call = "\${kind.label} '$name($argList)' on \${type.name}"
    if (scored.isEmpty()) {
        val available = named.joinToString("; ") { formatMethodSignature(it) }
        throw NoSuchMethodException("No matching $call. Candidates: $available")
    }
    val maximal = scored.filter { candidate -> scored.none { it.dominates(candidate) } }
    val conflicts = maximal.joinToString("; ") { formatMethodSignature(it.method) }
    throw IllegalArgumentException(
        "Ambiguous $call. Candidates: $conflicts. Pass an explicit java.lang.reflect.Method to disambiguate.",
    )
}

private fun scoreArgument(param: Class<*>, arg: Any?): Int {
    if (arg == null) return if (param.isPrimitive) 0 else 1
    val argClass = arg.javaClass
    return when {
        param == argClass -> 3
        param.isPrimitive && param.kotlin.javaObjectType == argClass -> 2
        !param.isPrimitive && param.isAssignableFrom(argClass) -> 1
        else -> 0
    }
}

private fun invokeMethod(target: Any?, method: Method, args: Array<out Any?>): Any? {
    method.isAccessible = true
    return try {
        method.invoke(target, *args)
    } catch (failure: InvocationTargetException) {
        throw failure.targetException ?: failure
    }
}

private fun safeKeyPreview(key: Any?): String = when (key) {
    null -> "null"
    is String -> key
    is Boolean, is Byte, is Short, is Int, is Long, is Float, is Double, is Char -> key.toString()
    is Enum<*> -> "\${key.javaClass.simpleName}.\${key.name}"
    is Class<*> -> key.name
    else -> "<\${key.javaClass.name}>"
}

private fun summarizeProperties(type: Class<*>, query: String, writableOnly: Boolean): String {
    val names = LinkedHashSet<String>()
    for (current in hierarchy(type)) {
        if (current != type && current.name in INSPECT_STOP_CLASSES) break
        for (field in current.declaredFields) {
            if (!Modifier.isStatic(field.modifiers) && !field.isSynthetic) {
                names.add(field.name)
            }
        }
        for (method in current.declaredMethods) {
            if (Modifier.isStatic(method.modifiers) || method.isBridge || method.isSynthetic) continue
            val mName = method.name.substringBefore('$')
            if (writableOnly) {
                if (method.parameterTypes.size == 1 && mName.startsWith("set") && mName.length > 3 && mName[3].isUpperCase()) {
                    names.add(mName.substring(3).replaceFirstChar { it.lowercaseChar() })
                }
            } else if (method.parameterTypes.isEmpty()) {
                when {
                    mName.startsWith("get") && mName.length > 3 && mName[3].isUpperCase() ->
                        names.add(mName.substring(3).replaceFirstChar { it.lowercaseChar() })
                    mName.startsWith("is") && mName.length > 2 && mName[2].isUpperCase() ->
                        names.add(mName)
                }
            }
        }
    }
    val lower = query.lowercase()
    val sorted = names.sortedWith(
        compareBy<String>(
            { !it.lowercase().contains(lower) },
            { it },
        ),
    )
    val shown = sorted.take(MAX_DIAGNOSTIC_CANDIDATES)
    val tail = if (sorted.size > shown.size) ", ... (+\${sorted.size - shown.size} more)" else ""
    return shown.joinToString(", ") + tail
}

private fun describeArg(arg: Any?): String = when (arg) {
    null -> "null"
    else -> simpleTypeName(arg.javaClass)
}

private fun simpleTypeName(type: Class<*>): String {
    if (type.isArray) return "\${simpleTypeName(type.componentType)}[]"
    val simple = type.simpleName
    return if (simple.isNotEmpty()) simple else type.name
}

private fun formatMethodSignature(method: Method, includeStaticPrefix: Boolean = false): String {
    val prefix = if (includeStaticPrefix && Modifier.isStatic(method.modifiers)) "static " else ""
    val params = method.parameterTypes.joinToString(", ") { simpleTypeName(it) }
    return "$prefix\${method.name}($params): \${simpleTypeName(method.returnType)}"
}
`;
