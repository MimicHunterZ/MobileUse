package io.github.mimichunterz.mobileuse.compose

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.view.View
import androidx.compose.runtime.tooling.CompositionData
import androidx.compose.ui.layout.LayoutInfo
import androidx.compose.ui.platform.isDebugInspectorInfoEnabled
import androidx.compose.ui.tooling.data.Group
import androidx.compose.ui.tooling.data.NodeGroup
import androidx.compose.ui.tooling.data.asTree
import io.github.mimichunterz.mobileuse.protocol.ComposeCallSite
import io.github.mimichunterz.mobileuse.protocol.ComposeLocation
import io.github.mimichunterz.mobileuse.protocol.LocationUnavailable
import io.github.mimichunterz.mobileuse.protocol.UiLocateResult
import kotlin.math.abs

internal object ComposeSourceLookup {
    private val enabled = try {
        Class.forName("androidx.compose.ui.tooling.data.SlotTreeKt", false, javaClass.classLoader)
        true
    } catch (_: ClassNotFoundException) { false } catch (_: LinkageError) { false }

    fun prepare() { if (enabled) isDebugInspectorInfoEnabled = true }

    fun locate(host: View, layout: LayoutInfo, checkActive: () -> Unit): UiLocateResult {
        if (!enabled) return LocationUnavailable("Add ui-tooling-data to the debug build")
        return try {
            ComposeTables.locate(host, layout, checkActive)
        } catch (_: LinkageError) {
            LocationUnavailable("Compose tooling version is incompatible")
        }
    }
}

@OptIn(androidx.compose.ui.tooling.data.UiToolingDataApi::class)
private object ComposeTables {
    private class Frame(val group: Group, val parent: Frame?)

    fun locate(host: View, layout: LayoutInfo, checkActive: () -> Unit): UiLocateResult {
        val tables = host.getTag(androidx.compose.ui.R.id.inspection_slot_table_set) as? Set<*>
        if (tables.isNullOrEmpty()) return LocationUnavailable("No inspection tables for this Compose host")
        val calls = linkedSetOf<ComposeCallSite>()
        for (table in tables.filterIsInstance<CompositionData>()) {
            checkActive()
            val stack = ArrayDeque<Frame>()
            stack.add(Frame(table.asTree(), null))
            while (stack.isNotEmpty()) {
                checkActive()
                val frame = stack.removeLast()
                val group = frame.group
                if (group is NodeGroup && group.node === layout) {
                    var ancestor: Frame? = frame
                    while (ancestor != null) {
                        checkActive()
                        val call = ancestor.group
                        val loc = call.location
                        val file = loc?.sourceFile
                        val name = call.name
                        if (!name.isNullOrBlank() && !file.isNullOrBlank() && loc.lineNumber > 0 && loc.offset >= 0 && loc.length >= 0) {
                            calls.add(ComposeCallSite(file, loc.packageHash, loc.lineNumber, loc.offset, loc.length, name))
                        }
                        ancestor = ancestor.parent
                    }
                } else {
                    for (child in group.children) stack.add(Frame(child, frame))
                }
            }
        }
        if (calls.isEmpty()) return LocationUnavailable("No compiler call site matched this exact Compose layout")
        val packages = mutableSetOf(host.context.packageName)
        var ctx: Context? = host.context
        while (ctx is ContextWrapper) {
            if (ctx is Activity) { ctx.javaClass.`package`?.name?.let(packages::add); break }
            ctx = ctx.baseContext.takeUnless { it === ctx }
        }
        val hashes = packages.map { abs(it.hashCode()) }.toSet()
        return ComposeLocation(calls.sortedBy { if (it.packageHash in hashes) 0 else 1 })
    }
}
