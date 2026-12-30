package io.github.mimichunterz.mobileuse.sdk

import android.annotation.SuppressLint
import android.os.Build
import android.os.Handler
import android.view.Display
import android.view.View
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.view.inputmethod.InputMethodManager
import io.github.mimichunterz.mobileuse.core.ForegroundTracker
import io.github.mimichunterz.mobileuse.core.InputConnectionGuard
import io.github.mimichunterz.mobileuse.core.MobileUseException
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import org.lsposed.hiddenapibypass.HiddenApiBypass

internal class ServedEditor private constructor(
    private val view: View,
    private val manager: InputMethodManager,
    private val wrapper: Any,
    val connection: InputConnection,
    val info: EditorInfo,
    val handler: Handler,
) {
    fun checkCurrent(tracker: ForegroundTracker, guards: List<InputConnectionGuard>) {
        requireForeground(tracker)
        if (!view.isAttachedToWindow || !view.hasWindowFocus() || !view.isFocused ||
            view.display?.displayId != Display.DEFAULT_DISPLAY || !manager.isActive(view) ||
            !manager.isAcceptingText || ServedConnection.wrapper(manager) !== wrapper ||
            ServedConnection.current(wrapper) !== connection || ServedConnection.info(manager) !== info
        ) {
            throw MobileUseException(ErrorCode.NOT_FOUND, "Focused editor changed before input")
        }
        for (guard in guards) guard.checkInputConnection(view, connection)
    }

    companion object {
        fun focused(tracker: ForegroundTracker, guards: List<InputConnectionGuard>): ServedEditor {
            requireForeground(tracker)
            val windows = WindowRoots.activeWindowRoots(tracker).filter {
                it.display?.displayId == Display.DEFAULT_DISPLAY && it.hasWindowFocus()
            }
            if (windows.size > 1) throw MobileUseException(ErrorCode.AMBIGUOUS, "Multiple focused Android windows")
            val view = windows.singleOrNull()?.findFocus() ?: missingEditor()
            val manager = view.context.getSystemService(InputMethodManager::class.java) ?: missingEditor()
            if (!manager.isActive(view) || !manager.isAcceptingText) missingEditor()
            val wrapper = ServedConnection.wrapper(manager) ?: missingEditor()
            val connection = ServedConnection.current(wrapper) ?: missingEditor()
            val info = ServedConnection.info(manager) ?: missingEditor()
            val handler = connection.handler ?: view.handler ?: missingEditor()
            for (guard in guards) guard.checkInputConnection(view, connection)
            return ServedEditor(view, manager, wrapper, connection, info, handler)
        }

        private fun requireForeground(tracker: ForegroundTracker) {
            if (!tracker.isForeground) throw MobileUseException(ErrorCode.APP_NOT_FOREGROUND, "Target app is in the background")
        }

        private fun missingEditor(): Nothing =
            throw MobileUseException(ErrorCode.NOT_FOUND, "No active input connection for the focused view")
    }
}

@SuppressLint("PrivateApi", "DiscouragedPrivateApi")
private object ServedConnection {
    init {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            runCatching {
                HiddenApiBypass.addHiddenApiExemptions(
                    "Landroid/view/inputmethod/InputMethodManager;",
                    "Landroid/view/inputmethod/RemoteInputConnectionImpl;",
                    "Lcom/android/internal/inputmethod/RemoteInputConnectionImpl;",
                    "Lcom/android/internal/view/IInputConnectionWrapper;",
                )
            }
        }
    }

    private val wrapperField by lazy {
        field(if (Build.VERSION.SDK_INT >= 33) "mServedInputConnection" else "mServedInputConnectionWrapper")
    }
    private val infoField by lazy {
        field(if (Build.VERSION.SDK_INT >= 34) "mCurrentEditorInfo" else "mCurrentTextBoxAttribute")
    }
    private val getConnection by lazy {
        wrapperField.type.getMethod("getInputConnection").apply { isAccessible = true }
    }

    private fun field(name: String) =
        InputMethodManager::class.java.getDeclaredField(name).apply { isAccessible = true }

    fun wrapper(manager: InputMethodManager): Any? = read { wrapperField.get(manager) }

    fun current(wrapper: Any): InputConnection? = read { getConnection.invoke(wrapper) as InputConnection? }

    fun info(manager: InputMethodManager): EditorInfo? = read { infoField.get(manager) as EditorInfo? }

    private inline fun <T> read(block: () -> T): T = try {
        block()
    } catch (failure: Exception) {
        throw MobileUseException(ErrorCode.UNSUPPORTED, "Cannot inspect Android input connection: ${failure.javaClass.simpleName}")
    }
}
