package io.github.mimichunterz.mobileuse.sdk

import android.app.Application
import android.os.Build
import android.util.Base64
import dalvik.system.DexClassLoader
import dalvik.system.InMemoryDexClassLoader
import io.github.mimichunterz.mobileuse.core.EvalRequestContext
import io.github.mimichunterz.mobileuse.core.EvalService
import io.github.mimichunterz.mobileuse.core.MainThread
import io.github.mimichunterz.mobileuse.core.MobileUseContext
import io.github.mimichunterz.mobileuse.core.MobileUseException
import io.github.mimichunterz.mobileuse.core.NodeHandle
import io.github.mimichunterz.mobileuse.core.currentRequestCheck
import io.github.mimichunterz.mobileuse.protocol.AndroidEvalParams
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.EvalErrorData
import io.github.mimichunterz.mobileuse.protocol.EvalExecution
import io.github.mimichunterz.mobileuse.protocol.EvalNode
import io.github.mimichunterz.mobileuse.protocol.EvalObject
import io.github.mimichunterz.mobileuse.protocol.EvalThread
import io.github.mimichunterz.mobileuse.protocol.EvalUnbound
import io.github.mimichunterz.mobileuse.protocol.EvalValue
import java.io.File
import java.lang.reflect.InvocationTargetException
import java.nio.ByteBuffer
import java.util.IdentityHashMap
import java.util.UUID

internal class EvalModule(
    private val ctx: MobileUseContext,
    private val capture: UiCapture,
) : EvalService {
    override suspend fun evaluate(params: AndroidEvalParams, context: EvalRequestContext): EvalValue {
        val checkCoroutine = currentRequestCheck()
        var started = false
        try {
            val objects = context.objects
            val target = params.target
            if (target is EvalNode && target.localId <= 0) {
                throw MobileUseException(ErrorCode.INVALID_ARGS, "Invalid eval node")
            }
            val checkActive: () -> Unit = {
                checkCoroutine()
                context.checkActive()
            }
            checkActive()
            val loader = loadDex(params.dex, ctx.application.classLoader)
            val entry = loader.loadClass("io.github.mimichunterz.mobileuse.eval.SnippetKt")
            check(entry.classLoader === loader) { "Host defines the eval entry point" }
            val create = entry.getMethod("create", Application::class.java, Any::class.java)
            fun instance(node: Any): Any {
                if (node !is NodeHandle) return node
                return node.evalTarget ?: throw MobileUseException(ErrorCode.UNSUPPORTED, "No Android instance for this virtual node")
            }
            suspend fun run(self: Any?): EvalValue {
                @Suppress("UNCHECKED_CAST")
                val execute = try {
                    create.invoke(null, ctx.application, self) as (suspend () -> Any?)
                } catch (failure: InvocationTargetException) {
                    throw failure.targetException
                }
                checkActive()
                started = true
                val result = execute()
                checkActive()
                return EvalEncoder(objects, checkActive).encodeValue(result)
            }
            val self = when (target) {
                EvalUnbound -> null
                is EvalObject -> objects.resolve(target.handle)
                    ?: throw MobileUseException(ErrorCode.STALE_REF, "Object collected or session changed")
                is EvalNode -> return when (params.thread) {
                    EvalThread.MAIN -> capture.withTarget(
                        target.localId,
                        forEval = true,
                        registry = context.registry,
                        callerActive = context.isActive,
                    ) { run(instance(it)) }
                    EvalThread.WORKER -> run(
                        capture.withTarget(
                            target.localId,
                            forEval = true,
                            registry = context.registry,
                            callerActive = context.isActive,
                            operation = ::instance,
                        ),
                    )
                }
            }
            return when (params.thread) {
                EvalThread.MAIN -> MainThread.runSuspending { run(self) }
                EvalThread.WORKER -> run(self)
            }
        } catch (cause: Throwable) {
            checkCoroutine()
            val code = if (started) ErrorCode.EVAL_FAILED else (cause as? MobileUseException)?.code ?: ErrorCode.INTERNAL
            val execution = if (started) EvalExecution.FAILED else EvalExecution.NOT_STARTED
            val message = when {
                started -> formatEvalFailure(cause)
                cause is MobileUseException -> cause.message
                else -> cause.toString()
            }
            throw MobileUseException(code, message, EvalErrorData(execution))
        }
    }

    private fun loadDex(dex: List<String>, parent: ClassLoader): ClassLoader {
        if (dex.isEmpty()) {
            throw MobileUseException(ErrorCode.INVALID_ARGS, "Empty DEX payload")
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return loadDexFromDisk(dex, parent)
        }
        val buffers = dex.map { ByteBuffer.wrap(Base64.decode(it, Base64.NO_WRAP)) }
        if (buffers.size == 1) return InMemoryDexClassLoader(buffers.single(), parent)
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O_MR1) {
            throw MobileUseException(ErrorCode.UNSUPPORTED, "Multiple DEX buffers require API 27")
        }
        return InMemoryDexClassLoader(buffers.toTypedArray(), parent)
    }

    private fun loadDexFromDisk(dex: List<String>, parent: ClassLoader): ClassLoader {
        val runDir = File(cacheDir(ctx.application), UUID.randomUUID().toString())
        val dexDir = File(runDir, "dex")
        val oatDir = File(runDir, "oat")
        if (!dexDir.mkdirs() || !oatDir.mkdirs()) {
            runDir.deleteRecursively()
            throw MobileUseException(ErrorCode.INTERNAL, "Cannot create eval cache directory")
        }
        try {
            val paths = dex.mapIndexed { index, encoded ->
                val file = File(dexDir, "classes$index.dex")
                file.writeBytes(Base64.decode(encoded, Base64.NO_WRAP))
                file.absolutePath
            }
            return DexClassLoader(paths.joinToString(File.pathSeparator), oatDir.absolutePath, null, parent)
        } catch (t: Throwable) {
            runDir.deleteRecursively()
            throw t
        }
    }

    companion object {
        private const val CACHE_DIR_NAME = "mobileuse-eval"

        private fun cacheDir(application: Application): File = File(application.codeCacheDir, CACHE_DIR_NAME)

        internal fun clearCache(application: Application) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) return
            runCatching { cacheDir(application).deleteRecursively() }
        }
    }
}

private const val MAX_EVAL_FAILURE_FRAMES = 4
private const val SNIPPET_CLASS_NAME = "io.github.mimichunterz.mobileuse.eval.SnippetKt"

internal fun formatEvalFailure(cause: Throwable): String {
    val visited = IdentityHashMap<Throwable, Boolean>()
    val chain = ArrayList<Throwable>()
    var root: Throwable = cause
    while (root is InvocationTargetException) {
        if (visited.put(root, true) != null) break
        chain.add(root)
        val target = root.targetException ?: break
        root = target
    }

    val header = root.message?.takeIf { it.isNotEmpty() }?.let { "${root.javaClass.name}: $it" }
        ?: root.javaClass.name

    val frames = ArrayList<StackTraceElement>(MAX_EVAL_FAILURE_FRAMES + 1)
    for (frame in root.stackTrace) {
        if (isInternalEvalFrame(frame)) continue
        frames.add(frame)
        if (frames.size >= MAX_EVAL_FAILURE_FRAMES) break
    }

    if (frames.none(::isSnippetFrame)) {
        val snippetFrame = findFirstSnippetFrame(root)
            ?: chain.firstNotNullOfOrNull(::findFirstSnippetFrame)
        if (snippetFrame != null) {
            frames.add(snippetFrame)
        }
    }

    if (frames.isEmpty()) return header
    return buildString {
        append(header)
        for (frame in frames) {
            append("\n  ")
            append(formatEvalFrame(frame))
        }
    }
}

private fun isInternalEvalFrame(frame: StackTraceElement): Boolean {
    val cls = frame.className
    return cls.startsWith("java.lang.reflect.") ||
        cls.startsWith("jdk.internal.reflect.") ||
        cls.startsWith("sun.reflect.") ||
        cls == "io.github.mimichunterz.mobileuse.sdk.EvalModule" ||
        cls.startsWith("io.github.mimichunterz.mobileuse.sdk.EvalModule$") ||
        cls == "io.github.mimichunterz.mobileuse.sdk.EvalModuleKt" ||
        cls == "io.github.mimichunterz.mobileuse.eval.EvalScope" ||
        cls.startsWith("io.github.mimichunterz.mobileuse.eval.EvalScope$") ||
        cls == "io.github.mimichunterz.mobileuse.eval.EvalHelpersKt" ||
        cls.startsWith("io.github.mimichunterz.mobileuse.eval.EvalHelpersKt$")
}

private fun isSnippetFrame(frame: StackTraceElement): Boolean {
    val cls = frame.className
    return cls == SNIPPET_CLASS_NAME || cls.startsWith("$SNIPPET_CLASS_NAME$")
}

private fun findFirstSnippetFrame(throwable: Throwable): StackTraceElement? =
    throwable.stackTrace.firstOrNull(::isSnippetFrame)

private fun formatEvalFrame(frame: StackTraceElement): String {
    val fileName = frame.fileName
    if (isSnippetFrame(frame) && fileName != null && frame.lineNumber > 0) {
        return "at $fileName:${frame.lineNumber}"
    }
    return "at $frame"
}
