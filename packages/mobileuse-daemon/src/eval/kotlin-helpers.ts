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

    fun prop(target: Any, path: String): Any? {
        val segments = splitPath(path)
        var current: Any? = target
        for (index in segments.indices) {
            val owner = current ?: run {
                val prefix = segments.subList(0, index).joinToString(".")
                throw NullPointerException("Property '$prefix' is null while resolving '$path'")
            }
            current = readSegment(owner, segments[index])
        }
        return current
    }

    fun setProp(target: Any, path: String, value: Any?) {
        val segments = splitPath(path)
        var current: Any? = target
        for (index in 0 until segments.size - 1) {
            val owner = current ?: run {
                val prefix = segments.subList(0, index).joinToString(".")
                throw NullPointerException("Property '$prefix' is null while resolving '$path'")
            }
            current = readSegment(owner, segments[index])
        }
        val owner = current ?: run {
            val prefix = segments.subList(0, segments.size - 1).joinToString(".")
            throw NullPointerException("Property '$prefix' is null while resolving '$path'")
        }
        writeSegment(owner, segments.last(), value)
    }

    fun call(target: Any, name: String, vararg args: Any?): Any? {
        val method = resolveMethod(target.javaClass, name, args, staticOnly = false, suspendOnly = false)
        return invokeMethod(target, method, args)
    }

    fun call(target: Any?, method: Method, vararg args: Any?): Any? =
        invokeMethod(target, method, args)

    fun callStatic(className: String, name: String, vararg args: Any?): Any? =
        callStatic(clazz(className), name, *args)

    fun callStatic(type: Class<*>, name: String, vararg args: Any?): Any? {
        val method = resolveMethod(type, name, args, staticOnly = true, suspendOnly = false)
        return invokeMethod(null, method, args)
    }

    suspend fun callSuspend(target: Any, name: String, vararg args: Any?): Any? {
        val method = resolveMethod(target.javaClass, name, args, staticOnly = false, suspendOnly = true)
        return callSuspend(target, method, *args)
    }

    suspend fun callSuspend(target: Any?, method: Method, vararg args: Any?): Any? {
        require(method.returnType == Any::class.java && method.parameterTypes.lastOrNull() == Continuation::class.java) {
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
        val seen = IdentityHashMap<Any, Boolean>()
        return inspectObject(target, depth.coerceAtLeast(0), seen)
    }

    fun methods(target: Any, filter: String = ""): List<String> {
        val type = if (target is Class<*>) target else target.javaClass
        val all = LinkedHashMap<MethodKey, Method>()
        collectHierarchyMethods(type, staticOnly = false, includeStatic = true, into = all)
        return all.values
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
}

private data class MethodKey(
    val isStatic: Boolean,
    val name: String,
    val params: List<Class<*>>,
)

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

private fun splitPath(path: String): List<String> {
    if (path.isEmpty()) throw IllegalArgumentException("Property path must not be empty")
    val segments = path.split('.')
    if (segments.any { it.isEmpty() }) {
        throw IllegalArgumentException("Invalid property path: '$path'")
    }
    return segments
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
    val zeroArgMethods = collectInstanceMethods(type).filter { it.parameterTypes.isEmpty() }
    val cap = capitalizeSegment(segment)
    val exactNames = if (isBooleanIsName(segment)) {
        listOf("get$cap", segment)
    } else {
        listOf("get$cap", "is$cap")
    }

    for (name in exactNames) {
        val publicMatch = zeroArgMethods.firstOrNull { it.name == name && Modifier.isPublic(it.modifiers) }
        if (publicMatch != null) return invokeMethod(target, publicMatch, emptyArray())
        val nonPublicMatch = zeroArgMethods.firstOrNull { it.name == name }
        if (nonPublicMatch != null) return invokeMethod(target, nonPublicMatch, emptyArray())
    }

    val internalBases = linkedSetOf("get$cap", "is$cap", segment)
    val internalMatches = LinkedHashMap<String, Method>()
    for (method in zeroArgMethods) {
        if (internalBases.any { isInternalVariant(method.name, it) }) {
            if (!internalMatches.containsKey(method.name)) {
                internalMatches[method.name] = method
            }
        }
    }
    if (internalMatches.size == 1) {
        return invokeMethod(target, internalMatches.values.single(), emptyArray())
    }
    if (internalMatches.size > 1) {
        val list = internalMatches.values.joinToString(", ") { formatMethodSignature(it) }
        throw IllegalArgumentException(
            "Ambiguous internal getter for '$segment' on \${type.name}: $list",
        )
    }

    val field = findInstanceField(type, segment)
    if (field != null) {
        field.isAccessible = true
        return field.get(target)
    }

    val summary = summarizeProperties(type, segment, writableOnly = false)
    val suffix = if (summary.isNotEmpty()) ". Available: $summary" else ""
    throw NoSuchFieldException("Property '$segment' not found on \${type.name}$suffix")
}

private fun writeSegment(target: Any, leaf: String, value: Any?) {
    val type = target.javaClass
    val cap = capitalizeSegment(leaf)
    val exactNames = if (isBooleanIsName(leaf)) {
        listOf("set$cap", "set\${leaf.substring(2)}")
    } else {
        listOf("set$cap")
    }

    val oneArgMethods = collectInstanceMethods(type).filter { it.parameterTypes.size == 1 }
    val exactSetters = oneArgMethods.filter { it.name in exactNames }
    val setters = if (exactSetters.isNotEmpty()) {
        exactSetters
    } else {
        oneArgMethods.filter { method -> exactNames.any { isInternalVariant(method.name, it) } }
    }

    if (setters.isNotEmpty()) {
        val args = arrayOf(value)
        val matched = selectBestOverload(
            type = type,
            requestedName = exactNames.first(),
            candidates = setters,
            allNamed = setters,
            args = args,
            dropLastParam = false,
            kindLabel = "setter",
        )
        invokeMethod(target, matched, args)
        return
    }

    val field = findInstanceField(type, leaf)
    if (field != null) {
        if (!isValueCompatibleWithType(field.type, value)) {
            throw IllegalArgumentException(
                "Cannot assign \${describeArg(value)} to field '\${field.name}: \${simpleTypeName(field.type)}' on \${type.name}",
            )
        }
        field.isAccessible = true
        field.set(target, value)
        return
    }

    val summary = summarizeProperties(type, leaf, writableOnly = true)
    val suffix = if (summary.isNotEmpty()) ". Available: $summary" else ""
    throw NoSuchFieldException("Property '$leaf' not found on \${type.name}$suffix")
}

private fun findInstanceField(type: Class<*>, name: String): Field? {
    var current: Class<*>? = type
    while (current != null) {
        for (field in current.declaredFields) {
            if (field.name == name && !Modifier.isStatic(field.modifiers)) return field
        }
        current = current.superclass
    }
    return null
}

private fun collectInstanceMethods(type: Class<*>): List<Method> {
    val map = LinkedHashMap<MethodKey, Method>()
    collectHierarchyMethods(type, staticOnly = false, includeStatic = false, into = map)
    return map.values.toList()
}

private fun collectStaticMethods(type: Class<*>): List<Method> {
    val map = LinkedHashMap<MethodKey, Method>()
    collectHierarchyMethods(type, staticOnly = true, includeStatic = true, into = map)
    return map.values.toList()
}

private fun collectHierarchyMethods(
    type: Class<*>,
    staticOnly: Boolean,
    includeStatic: Boolean,
    into: LinkedHashMap<MethodKey, Method>,
) {
    val visitedInterfaces = HashSet<Class<*>>()
    fun addMethods(owner: Class<*>) {
        for (method in owner.declaredMethods) {
            if (method.isBridge || method.isSynthetic) continue
            val isStatic = Modifier.isStatic(method.modifiers)
            if (staticOnly && !isStatic) continue
            if (!includeStatic && isStatic) continue
            val key = MethodKey(isStatic, method.name, method.parameterTypes.toList())
            if (!into.containsKey(key)) {
                into[key] = method
            }
        }
    }
    fun walkInterfaces(interfaces: Array<Class<*>>) {
        for (iface in interfaces) {
            if (!visitedInterfaces.add(iface)) continue
            addMethods(iface)
            walkInterfaces(iface.interfaces)
        }
    }
    var current: Class<*>? = type
    while (current != null) {
        addMethods(current)
        walkInterfaces(current.interfaces)
        current = current.superclass
    }
}

private fun resolveMethod(
    type: Class<*>,
    name: String,
    args: Array<out Any?>,
    staticOnly: Boolean,
    suspendOnly: Boolean,
): Method {
    val pool = if (staticOnly) collectStaticMethods(type) else collectInstanceMethods(type)
    val exact = pool.filter { it.name == name }
    val named = if (exact.isNotEmpty()) {
        exact
    } else {
        pool.filter { isInternalVariant(it.name, name) }
    }
    if (named.isEmpty()) {
        val kind = when {
            staticOnly -> "static method"
            suspendOnly -> "suspend method"
            else -> "method"
        }
        throw NoSuchMethodException("No $kind named '$name' on \${type.name}")
    }
    val candidates = if (suspendOnly) {
        named.filter {
            it.returnType == Any::class.java && it.parameterTypes.lastOrNull() == Continuation::class.java
        }
    } else {
        named
    }
    val kindLabel = when {
        staticOnly -> "static method"
        suspendOnly -> "suspend method"
        else -> "method"
    }
    return selectBestOverload(
        type = type,
        requestedName = name,
        candidates = candidates,
        allNamed = named,
        args = args,
        dropLastParam = suspendOnly,
        kindLabel = kindLabel,
    )
}

private class ScoredMethod(
    val method: Method,
    val params: List<Class<*>>,
    val scores: IntArray,
)

private fun selectBestOverload(
    type: Class<*>,
    requestedName: String,
    candidates: List<Method>,
    allNamed: List<Method>,
    args: Array<out Any?>,
    dropLastParam: Boolean,
    kindLabel: String,
): Method {
    val scored = ArrayList<ScoredMethod>()
    for (method in candidates) {
        val rawParams = method.parameterTypes
        val params = if (dropLastParam) rawParams.take(rawParams.size - 1) else rawParams.toList()
        val scores = scoreArguments(params, args) ?: continue
        scored.add(ScoredMethod(method, params, scores))
    }

    if (scored.isEmpty()) {
        val argList = args.joinToString(", ") { describeArg(it) }
        val available = allNamed.joinToString("; ") { formatMethodSignature(it) }
        throw NoSuchMethodException(
            "No matching $kindLabel '$requestedName($argList)' on \${type.name}. Candidates: $available",
        )
    }
    if (scored.size == 1) return scored.single().method

    fun dominates(a: ScoredMethod, b: ScoredMethod): Boolean {
        var strictlyBetter = false
        for (i in a.scores.indices) {
            val cmp = compareParamMatch(a.scores[i], a.params[i], b.scores[i], b.params[i])
            if (cmp < 0) return false
            if (cmp > 0) strictlyBetter = true
        }
        return strictlyBetter
    }

    val best = scored.filter { candidate ->
        scored.all { other -> candidate === other || dominates(candidate, other) }
    }
    if (best.size == 1) return best.single().method

    val maximal = scored.filter { candidate ->
        scored.none { other -> other !== candidate && dominates(other, candidate) }
    }
    val argList = args.joinToString(", ") { describeArg(it) }
    val conflicts = maximal.joinToString("; ") { formatMethodSignature(it.method) }
    throw IllegalArgumentException(
        "Ambiguous $kindLabel '$requestedName($argList)' on \${type.name}. Candidates: $conflicts. Pass an explicit java.lang.reflect.Method to disambiguate.",
    )
}

private fun scoreArguments(params: List<Class<*>>, args: Array<out Any?>): IntArray? {
    if (params.size != args.size) return null
    val scores = IntArray(params.size)
    for (i in params.indices) {
        val param = params[i]
        val arg = args[i]
        if (arg == null) {
            if (param.isPrimitive) return null
            scores[i] = 1
            continue
        }
        val argClass = arg.javaClass
        val score = when {
            param == argClass -> 3
            param.isPrimitive && primitiveToWrapper(param) == argClass -> 2
            !param.isPrimitive && param.isAssignableFrom(argClass) -> 1
            else -> return null
        }
        scores[i] = score
    }
    return scores
}

private fun compareParamMatch(
    scoreA: Int,
    paramA: Class<*>,
    scoreB: Int,
    paramB: Class<*>,
): Int {
    if (scoreA != scoreB) return scoreA.compareTo(scoreB)
    if (scoreA == 1 && paramA != paramB) {
        val aMoreSpecific = paramB.isAssignableFrom(paramA)
        val bMoreSpecific = paramA.isAssignableFrom(paramB)
        if (aMoreSpecific && !bMoreSpecific) return 1
        if (bMoreSpecific && !aMoreSpecific) return -1
    }
    return 0
}

private fun isValueCompatibleWithType(param: Class<*>, value: Any?): Boolean {
    if (value == null) return !param.isPrimitive
    val valueClass = value.javaClass
    return param == valueClass ||
        (param.isPrimitive && primitiveToWrapper(param) == valueClass) ||
        (!param.isPrimitive && param.isAssignableFrom(valueClass))
}

private fun primitiveToWrapper(type: Class<*>): Class<*>? = when (type) {
    java.lang.Boolean.TYPE -> java.lang.Boolean::class.java
    java.lang.Byte.TYPE -> java.lang.Byte::class.java
    java.lang.Short.TYPE -> java.lang.Short::class.java
    java.lang.Integer.TYPE -> java.lang.Integer::class.java
    java.lang.Long.TYPE -> java.lang.Long::class.java
    java.lang.Float.TYPE -> java.lang.Float::class.java
    java.lang.Double.TYPE -> java.lang.Double::class.java
    java.lang.Character.TYPE -> java.lang.Character::class.java
    else -> null
}

private fun invokeMethod(target: Any?, method: Method, args: Array<out Any?>): Any? {
    method.isAccessible = true
    return try {
        method.invoke(target, *args)
    } catch (failure: InvocationTargetException) {
        throw failure.targetException ?: failure
    }
}

private fun inspectObject(
    target: Any,
    depth: Int,
    seen: IdentityHashMap<Any, Boolean>,
): Map<String, Any?> {
    seen[target] = true
    try {
        val fields = LinkedHashMap<String, Any?>()
        var current: Class<*>? = target.javaClass
        while (current != null && current.name !in INSPECT_STOP_CLASSES) {
            for (field in current.declaredFields) {
                if (Modifier.isStatic(field.modifiers) || field.isSynthetic) continue
                val key = if (fields.containsKey(field.name)) "\${current.simpleName}.\${field.name}" else field.name
                val value = runCatching {
                    field.isAccessible = true
                    field.get(target)
                }.fold(
                    onSuccess = { raw -> previewValue(raw, depth - 1, seen) },
                    onFailure = { error -> "<error: \${error.javaClass.simpleName}>" },
                )
                fields[key] = value
            }
            current = current.superclass
        }
        return linkedMapOf(
            "type" to target.javaClass.name,
            "fields" to fields,
        )
    } finally {
        seen.remove(target)
    }
}

private fun previewValue(
    value: Any?,
    remainingDepth: Int,
    seen: IdentityHashMap<Any, Boolean>,
): Any? {
    if (value == null) return null
    return when (value) {
        is Boolean, is Byte, is Short, is Int, is Long, is Float, is Double, is Char, is String -> value
        is Enum<*> -> "\${value.javaClass.simpleName}.\${value.name}"
        is Class<*> -> value.name
        is Collection<*> -> previewCollection(value, remainingDepth, seen)
        is Map<*, *> -> previewMap(value, remainingDepth, seen)
        else -> {
            if (value.javaClass.isArray) {
                previewArray(value, remainingDepth, seen)
            } else if (remainingDepth <= 0) {
                "<\${value.javaClass.name}>"
            } else if (seen.containsKey(value)) {
                "<cycle \${value.javaClass.name}>"
            } else {
                inspectObject(value, remainingDepth, seen)
            }
        }
    }
}

private fun previewCollection(
    collection: Collection<*>,
    remainingDepth: Int,
    seen: IdentityHashMap<Any, Boolean>,
): Any {
    val size = runCatching { collection.size }.getOrNull()
    val name = collection.javaClass.simpleName.ifEmpty { collection.javaClass.name }
    if (remainingDepth <= 0 || size == null) {
        return "$name(size=\${size ?: "?"})"
    }
    if (seen.containsKey(collection)) return "<cycle $name>"
    seen[collection] = true
    return try {
        runCatching {
            val items = ArrayList<Any?>()
            var count = 0
            for (item in collection) {
                if (count >= MAX_INSPECT_COLLECTION_ITEMS) {
                    items.add("... (+\${size - count} more)")
                    break
                }
                items.add(previewValue(item, remainingDepth - 1, seen))
                count++
            }
            items
        }.getOrElse { "$name(size=$size)" }
    } finally {
        seen.remove(collection)
    }
}

private fun previewMap(
    map: Map<*, *>,
    remainingDepth: Int,
    seen: IdentityHashMap<Any, Boolean>,
): Any {
    val size = runCatching { map.size }.getOrNull()
    val name = map.javaClass.simpleName.ifEmpty { map.javaClass.name }
    if (remainingDepth <= 0 || size == null) {
        return "$name(size=\${size ?: "?"})"
    }
    if (seen.containsKey(map)) return "<cycle $name>"
    seen[map] = true
    return try {
        runCatching {
            val result = LinkedHashMap<String, Any?>()
            var count = 0
            for ((k, v) in map.entries) {
                if (count >= MAX_INSPECT_COLLECTION_ITEMS) {
                    result["..."] = "+\${size - count} more"
                    break
                }
                val keyText = safeKeyPreview(k)
                result[keyText] = previewValue(v, remainingDepth - 1, seen)
                count++
            }
            result
        }.getOrElse { "$name(size=$size)" }
    } finally {
        seen.remove(map)
    }
}

private fun previewArray(
    array: Any,
    remainingDepth: Int,
    seen: IdentityHashMap<Any, Boolean>,
): Any {
    val length = JArray.getLength(array)
    val name = simpleTypeName(array.javaClass)
    if (remainingDepth <= 0) return "$name(size=$length)"
    if (seen.containsKey(array)) return "<cycle $name>"
    seen[array] = true
    return try {
        val items = ArrayList<Any?>()
        val limit = minOf(length, MAX_INSPECT_COLLECTION_ITEMS)
        for (i in 0 until limit) {
            items.add(previewValue(JArray.get(array, i), remainingDepth - 1, seen))
        }
        if (length > limit) {
            items.add("... (+\${length - limit} more)")
        }
        items
    } finally {
        seen.remove(array)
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
    var current: Class<*>? = type
    var walkedAny = false
    while (current != null && (!walkedAny || current.name !in INSPECT_STOP_CLASSES)) {
        walkedAny = true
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
        current = current.superclass
    }
    val lower = query.lowercase()
    val sorted = names.sortedWith(
        compareBy<String>(
            { !(it.lowercase().startsWith(lower) || it.lowercase().contains(lower)) },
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
