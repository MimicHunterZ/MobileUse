package io.github.mimichunterz.mobileuse.sdk

import java.lang.reflect.InvocationTargetException
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class EvalModuleTest {
    @Test
    fun unwrapsSingleAndNestedInvocationTargetExceptions() {
        val root = IllegalStateException("Cannot access database on the main thread")
        root.stackTrace = arrayOf(
            StackTraceElement("androidx.room.RoomDatabase", "assertNotMainThread", "RoomDatabase.kt", 412),
            StackTraceElement("java.lang.reflect.Method", "invoke", "Method.java", -2),
            StackTraceElement("io.github.mimichunterz.mobileuse.eval.EvalHelpersKt", "invokeMethod", "EvalHelpers.kt", 280),
            StackTraceElement("io.github.mimichunterz.mobileuse.eval.EvalScope", "call", "EvalHelpers.kt", 52),
            StackTraceElement("io.github.mimichunterz.mobileuse.eval.SnippetKt", "create\$execute", "Snippet.kt", 11),
            StackTraceElement("io.github.mimichunterz.mobileuse.sdk.EvalModule\$evaluate\$run\$1", "invokeSuspend", "EvalModule.kt", 64),
        )
        val inner = InvocationTargetException(root)
        val outer = InvocationTargetException(inner)

        val formatted = formatEvalFailure(outer)

        assertTrue(formatted.startsWith("java.lang.IllegalStateException: Cannot access database on the main thread"))
        assertTrue(formatted.contains("at androidx.room.RoomDatabase.assertNotMainThread(RoomDatabase.kt:412)"))
        assertTrue(formatted.contains("at Snippet.kt:11"))
        assertFalse(formatted.contains("java.lang.reflect.Method"))
        assertFalse(formatted.contains("EvalHelpersKt"))
        assertFalse(formatted.contains("EvalScope"))
        assertFalse(formatted.contains("EvalModule"))
    }

    @Test
    fun handlesCyclicInvocationTargetExceptionsWithoutHanging() {
        var second: InvocationTargetException? = null
        val first = object : InvocationTargetException(null, "outer") {
            override fun getTargetException(): Throwable? = second
        }
        second = InvocationTargetException(first, "inner")
        first.stackTrace = emptyArray()
        second.stackTrace = emptyArray()

        val formatted = formatEvalFailure(first)

        assertEquals("${first.javaClass.name}: outer", formatted)
    }

    @Test
    fun keepsAtMostFourBusinessFramesAndAppendsSnippetFrameFromOuterException() {
        val root = RuntimeException("boom")
        root.stackTrace = arrayOf(
            StackTraceElement("com.example.App", "step1", "App.kt", 10),
            StackTraceElement("com.example.App", "step2", "App.kt", 20),
            StackTraceElement("com.example.App", "step3", "App.kt", 30),
            StackTraceElement("com.example.App", "step4", "App.kt", 40),
            StackTraceElement("com.example.App", "step5", "App.kt", 50),
        )
        val wrapped = InvocationTargetException(root)
        wrapped.stackTrace = arrayOf(
            StackTraceElement("jdk.internal.reflect.NativeMethodAccessorImpl", "invoke0", "NativeMethodAccessorImpl.java", -2),
            StackTraceElement("io.github.mimichunterz.mobileuse.eval.SnippetKt", "create\$execute", "Snippet.kt", 9),
        )

        val formatted = formatEvalFailure(wrapped)
        val lines = formatted.lines()

        assertEquals("java.lang.RuntimeException: boom", lines[0])
        assertEquals(6, lines.size)
        assertTrue(lines.any { it.contains("step4") })
        assertFalse(lines.any { it.contains("step5") })
        assertEquals("  at Snippet.kt:9", lines.last())
    }

    @Test
    fun prefersTheRootSnippetAndKeepsSimilarlyNamedApplicationCode() {
        val root = RuntimeException("error")
        root.stackTrace = arrayOf(
            StackTraceElement("io.github.mimichunterz.mobileuse.eval.EvalHelpersKt\$call\$1", "invoke", "EvalHelpers.kt", 1),
            StackTraceElement("com.app.EvalModule", "invoke", "App.kt", 2),
            StackTraceElement("io.github.mimichunterz.mobileuse.eval.EvalScopeExtra", "call", "Extra.kt", 3),
            StackTraceElement("io.github.mimichunterz.mobileuse.eval.SnippetKt\$create\$1", "invoke", "Snippet.kt", 4),
        )
        val wrapped = InvocationTargetException(root)
        wrapped.stackTrace = arrayOf(
            StackTraceElement("io.github.mimichunterz.mobileuse.eval.SnippetKt", "create", "Snippet.kt", 5),
        )
        assertEquals(
            listOf(
                "java.lang.RuntimeException: error",
                "  at com.app.EvalModule.invoke(App.kt:2)",
                "  at io.github.mimichunterz.mobileuse.eval.EvalScopeExtra.call(Extra.kt:3)",
                "  at Snippet.kt:4",
            ),
            formatEvalFailure(wrapped).lines(),
        )
    }

    @Test
    fun omitsMessageSeparatorWhenRootMessageIsNullOrBlank() {
        val root = NullPointerException()
        root.stackTrace = arrayOf(
            StackTraceElement("io.github.mimichunterz.mobileuse.eval.SnippetKt", "create\$execute", "Snippet.kt", 7),
        )

        assertEquals(
            "java.lang.NullPointerException\n  at Snippet.kt:7",
            formatEvalFailure(root),
        )
    }
}
