package io.github.mimichunterz.mobileuse.sdk

import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import io.github.mimichunterz.mobileuse.core.InputConnectionGuard
import io.github.mimichunterz.mobileuse.core.InputEditException
import io.github.mimichunterz.mobileuse.core.InputService
import io.github.mimichunterz.mobileuse.core.MainThread
import io.github.mimichunterz.mobileuse.core.MobileUseContext
import io.github.mimichunterz.mobileuse.core.MobileUseException
import io.github.mimichunterz.mobileuse.core.ensureRequestActive
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.InputEditErrorData
import io.github.mimichunterz.mobileuse.protocol.InputEditFailure
import io.github.mimichunterz.mobileuse.protocol.InputEditResult
import io.github.mimichunterz.mobileuse.protocol.InputFillParams
import io.github.mimichunterz.mobileuse.protocol.InputPerformEditorActionParams
import io.github.mimichunterz.mobileuse.protocol.InputTypeParams
import kotlinx.coroutines.android.asCoroutineDispatcher
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext

internal class InputModule(context: MobileUseContext) : InputService {
    private val tracker = context.foregroundTracker
    private val guards = context.providers.filterIsInstance<InputConnectionGuard>()

    override suspend fun type(params: InputTypeParams, isActive: () -> Boolean) =
        edit(isActive) { type(params.text) }

    override suspend fun fill(params: InputFillParams, isActive: () -> Boolean) =
        edit(isActive) { fill(params.text) }

    override suspend fun performEditorAction(params: InputPerformEditorActionParams, isActive: () -> Boolean) =
        edit(isActive) { info -> action(info) }

    private suspend fun edit(isActive: () -> Boolean, operation: suspend Editor.(EditorInfo) -> Unit) =
        runEditorRequest(isActive) { beforeWrite ->
            MainThread.runSuspending {
                ensureRequestActive(isActive)
                val target = ServedEditor.focused(tracker, guards)
                withContext(target.handler.asCoroutineDispatcher().immediate) {
                    val editor = Editor(
                        connection = target.connection,
                        checkCurrent = {
                            ensureRequestActive(isActive)
                            MainThread.run { target.checkCurrent(tracker, guards) }
                        },
                        markWrite = beforeWrite,
                    )
                    editor.operation(target.info)
                }
            }
        }
}

internal suspend fun runEditorRequest(
    isActive: () -> Boolean,
    operation: suspend (beforeWrite: () -> Unit) -> Unit,
): InputEditResult {
    var delivery = InputEditFailure.NOT_SENT
    try {
        ensureRequestActive(isActive)
        operation {
            ensureRequestActive(isActive)
            delivery = InputEditFailure.UNKNOWN
        }
        return InputEditResult
    } catch (failure: Throwable) {
        currentCoroutineContext().ensureActive()
        val error = failure as? MobileUseException
        throw InputEditException(
            error?.code ?: ErrorCode.INTERNAL,
            error?.message ?: "Editor operation failed: ${failure.javaClass.simpleName}",
            InputEditErrorData(delivery),
        )
    }
}

internal class Editor(
    private val connection: InputConnection,
    private val checkCurrent: suspend () -> Unit,
    private val markWrite: () -> Unit,
) {
    suspend fun type(text: String) {
        finishComposition()
        commit(text)
    }

    suspend fun fill(text: String) {
        finishComposition()
        beforeWrite()
        // Compose may report false after selecting everything. Check both boundaries without extracting the field.
        connection.performContextMenuAction(android.R.id.selectAll)
        beforeWrite()
        if (connection.getTextBeforeCursor(1, 0)?.isEmpty() != true ||
            connection.getTextAfterCursor(1, 0)?.isEmpty() != true
        ) {
            throw MobileUseException(ErrorCode.UNSUPPORTED, "Cannot confirm selection of the entire field")
        }
        commit(text)
    }

    suspend fun action(info: EditorInfo) {
        checkCurrent()
        val id = editorAction(info.actionLabel, info.actionId, info.imeOptions)
        markWrite()
        if (!connection.performEditorAction(id)) {
            throw MobileUseException(ErrorCode.NOT_DELIVERED, "Editor did not accept the action")
        }
    }

    private suspend fun beforeWrite() {
        checkCurrent()
        markWrite()
    }

    private suspend fun finishComposition() {
        beforeWrite()
        if (!connection.finishComposingText()) {
            throw MobileUseException(ErrorCode.NOT_DELIVERED, "Editor did not finish composition")
        }
    }

    private suspend fun commit(text: String) {
        beforeWrite()
        if (!connection.commitText(text, 1)) {
            throw MobileUseException(ErrorCode.NOT_DELIVERED, "Editor did not accept the text")
        }
    }
}

private fun editorAction(label: CharSequence?, id: Int, options: Int): Int {
    if (!label.isNullOrEmpty() && id != EditorInfo.IME_ACTION_UNSPECIFIED) return id
    val action = options and EditorInfo.IME_MASK_ACTION
    if (action !in EditorInfo.IME_ACTION_GO..EditorInfo.IME_ACTION_PREVIOUS) {
        throw MobileUseException(ErrorCode.UNSUPPORTED, "Editor has no explicit action")
    }
    return action
}
