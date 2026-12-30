package io.github.mimichunterz.mobileuse.flutter

import io.flutter.embedding.android.FlutterView
import io.flutter.plugin.editing.InputConnectionAdaptor
import io.github.mimichunterz.mobileuse.core.MobileUseException
import io.github.mimichunterz.mobileuse.protocol.ErrorCode

// clearTextInputClient can leave Android and getLastInputConnection() pointing to the old adaptor.
internal fun checkFlutterEditor(view: FlutterView, connection: InputConnectionAdaptor) {
    val current = try {
        fields.isCurrent(view, connection)
    } catch (failure: Exception) {
        throw MobileUseException(ErrorCode.UNSUPPORTED, "Cannot inspect Flutter input client: ${failure.javaClass.simpleName}")
    }
    if (!current) throw MobileUseException(ErrorCode.NOT_FOUND, "Flutter input client is no longer active")
}

private val fields by lazy { FlutterEditorFields() }

private class FlutterEditorFields {
    private fun Class<*>.field(name: String) = getDeclaredField(name).apply { isAccessible = true }

    private val plugin = FlutterView::class.java.field("textInputPlugin")
    private val target = plugin.type.field("inputTarget")
    private val type = target.type.field("type")
    private val id = target.type.field("id")
    private val editable = plugin.type.field("mEditable")
    private val client = InputConnectionAdaptor::class.java.field("mClient")

    fun isCurrent(view: FlutterView, connection: InputConnectionAdaptor): Boolean {
        val input = plugin.get(view) ?: return false
        val active = target.get(input) ?: return false
        return matchesFlutterEditor(
            targetType = (type.get(active) as Enum<*>).name,
            targetId = id.getInt(active),
            editable = editable.get(input) as CharSequence,
            clientId = client.getInt(connection),
            clientEditable = connection.editable ?: return false,
        )
    }
}

internal fun matchesFlutterEditor(
    targetType: String,
    targetId: Int,
    editable: CharSequence,
    clientId: Int,
    clientEditable: CharSequence,
): Boolean = targetType == "FRAMEWORK_CLIENT" && targetId == clientId && editable === clientEditable
