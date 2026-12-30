package io.github.mimichunterz.mobileuse.sdk

import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnectionWrapper
import io.github.mimichunterz.mobileuse.core.InputEditException
import io.github.mimichunterz.mobileuse.core.MobileUseException
import io.github.mimichunterz.mobileuse.core.ensureRequestActive
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.InputEditFailure
import io.github.mimichunterz.mobileuse.protocol.InputEditResult
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue
import kotlinx.coroutines.runBlocking

class EditorTest {
    private class Connection : InputConnectionWrapper(null, false) {
        val calls = mutableListOf<String>()
        var before: String? = ""
        var after: String? = ""
        var finish = true
        var select = true
        var accept = true

        override fun finishComposingText(): Boolean {
            calls.add("finish")
            return finish
        }

        override fun performContextMenuAction(id: Int): Boolean {
            assertEquals(android.R.id.selectAll, id)
            calls.add("select")
            return select
        }

        override fun getTextBeforeCursor(n: Int, flags: Int) = before
        override fun getTextAfterCursor(n: Int, flags: Int) = after

        override fun commitText(text: CharSequence, newCursorPosition: Int): Boolean {
            assertEquals(1, newCursorPosition)
            calls.add("commit:$text")
            return accept
        }

        override fun performEditorAction(editorAction: Int): Boolean {
            calls.add("action:$editorAction")
            return accept
        }

        suspend fun edit(
            active: () -> Boolean = { true },
            current: () -> Boolean = { true },
            command: suspend Editor.() -> Unit,
        ) = runEditorRequest(active) { write ->
            Editor(
                connection = this,
                checkCurrent = {
                    ensureRequestActive(active)
                    if (!current()) throw MobileUseException(ErrorCode.NOT_FOUND, "Changed")
                },
                markWrite = write,
            ).command()
        }
    }

    @Test
    fun typeCommitsOnlyOnceWithoutSelectingAndFillChecksSelectionEvenWhenSelectReturnsFalse() = runBlocking {
        val connection = Connection()
        assertEquals(InputEditResult, connection.edit { type("移动🙂") })
        assertEquals(listOf("finish", "commit:移动🙂"), connection.calls)

        connection.calls.clear()
        connection.select = false
        assertEquals(InputEditResult, connection.edit { fill("") })
        assertEquals(listOf("finish", "select", "commit:"), connection.calls)
    }

    @Test
    fun partialOrUnreadableSelectionStopsBeforeCommit() = runBlocking {
        for ((before, after) in listOf("甲" to "", "" to "乙", null to "", "" to null)) {
            val connection = Connection()
            connection.before = before
            connection.after = after
            val failure = assertFailsWith<InputEditException> { connection.edit { fill("替换") } }
            assertEquals(ErrorCode.UNSUPPORTED, failure.code)
            assertEquals(InputEditFailure.UNKNOWN, failure.data.delivery)
            assertEquals(listOf("finish", "select"), connection.calls)
        }
    }

    @Test
    fun cancellationAndChangedTargetStopBeforeAnyWriteOrBetweenWrites() = runBlocking {
        for (stopAfter in listOf(emptyList(), listOf("finish"), listOf("finish", "select"))) {
            for (error in listOf(ErrorCode.TIMEOUT, ErrorCode.NOT_FOUND)) {
                val connection = Connection()
                val failure = assertFailsWith<InputEditException> {
                    connection.edit(
                        active = { error != ErrorCode.TIMEOUT || connection.calls != stopAfter },
                        current = { error != ErrorCode.NOT_FOUND || connection.calls != stopAfter },
                    ) { fill("替换") }
                }
                assertEquals(error, failure.code)
                assertEquals(if (stopAfter.isEmpty()) InputEditFailure.NOT_SENT else InputEditFailure.UNKNOWN, failure.data.delivery)
                assertEquals(stopAfter, connection.calls)
            }
        }
    }

    @Test
    fun rejectedEditsAreNeverRepeatedOrReportedAsSent() = runBlocking {
        val connection = Connection()
        connection.finish = false
        val composition = assertFailsWith<InputEditException> { connection.edit { type("abc") } }
        assertEquals(InputEditFailure.UNKNOWN, composition.data.delivery)
        assertEquals(listOf("finish"), connection.calls)

        connection.calls.clear()
        connection.finish = true
        connection.accept = false
        val commit = assertFailsWith<InputEditException> { connection.edit { fill("def") } }
        assertEquals(InputEditFailure.UNKNOWN, commit.data.delivery)
        assertEquals(listOf("finish", "select", "commit:def"), connection.calls)
    }

    @Test
    fun actionUsesCustomLabelThenMaskedOptionsWithoutEmulatingEnter() = runBlocking {
        val connection = Connection()
        val info = EditorInfo().apply {
            imeOptions = EditorInfo.IME_FLAG_NO_ENTER_ACTION or EditorInfo.IME_ACTION_SEND
            actionLabel = "预览"
            actionId = 42
        }
        connection.edit { action(info) }
        info.actionLabel = null
        connection.edit { action(info) }
        assertEquals(listOf("action:42", "action:${EditorInfo.IME_ACTION_SEND}"), connection.calls)

        connection.calls.clear()
        for (option in listOf(EditorInfo.IME_ACTION_UNSPECIFIED, EditorInfo.IME_ACTION_NONE, 255)) {
            info.imeOptions = option
            val failure = assertFailsWith<InputEditException> { connection.edit { action(info) } }
            assertEquals(ErrorCode.UNSUPPORTED, failure.code)
            assertEquals(InputEditFailure.NOT_SENT, failure.data.delivery)
        }
        info.imeOptions = EditorInfo.IME_ACTION_NONE
        val stale = assertFailsWith<InputEditException> {
            connection.edit(current = { false }) { action(info) }
        }
        assertEquals(ErrorCode.NOT_FOUND, stale.code)
        assertEquals(InputEditFailure.NOT_SENT, stale.data.delivery)
        assertTrue(connection.calls.isEmpty())
    }
}
