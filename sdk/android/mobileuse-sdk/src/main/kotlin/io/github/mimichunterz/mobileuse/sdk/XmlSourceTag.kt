package io.github.mimichunterz.mobileuse.sdk

import android.content.pm.ApplicationInfo
import android.content.res.Resources
import android.os.Build
import android.util.TypedValue
import android.view.View
import io.github.mimichunterz.mobileuse.protocol.XmlSourceLocation
import io.github.mimichunterz.mobileuse.protocol.XmlSourceOrigin
import java.util.Base64
import java.util.zip.CRC32

private const val TAG_ID = "mobileuse_locate_xml_source"
private val apkLayout = Regex("res/layout(?:-[a-zA-Z0-9+_-]+)?/[a-z][a-z0-9_]*\\.xml")
private val ownerProject = Regex(":(?:[a-zA-Z0-9_.-]+(?::[a-zA-Z0-9_.-]+)*)?")
private val ownerAar = Regex("[a-zA-Z0-9_.-]+:[a-zA-Z0-9_.-]+:[a-zA-Z0-9_.+-]+")

internal data class XmlSourceTag(val origin: XmlSourceOrigin, val owner: String, val sourcePath: String, val apkPath: String, val line: Int) {
    companion object {
        fun parse(value: Any?): XmlSourceTag? {
            if (value !is String || value.length > 8192) return null
            val fields = value.split('|', limit = 8)
            if (fields.size != 7 || fields[0] != "MUSE_XML_2" || !apkLayout.matches(fields[2])) return null
            val payload = value.substringBeforeLast('|')
            val checksum = CRC32().apply { update(payload.encodeToByteArray()) }.value
            if (fields[6] != checksum.toString()) return null
            val origin = XmlSourceOrigin.entries.firstOrNull { it.wireValue == fields[1] } ?: return null
            val decoder = Base64.getUrlDecoder()
            fun decode(encoded: String): String? = try {
                decoder.decode(encoded).decodeToString(throwOnInvalidSequence = true)
            } catch (_: IllegalArgumentException) { null } catch (_: java.nio.charset.CharacterCodingException) { null }
            val owner = decode(fields[3]) ?: return null
            val path = decode(fields[4]) ?: return null
            val validOwner = when (origin) {
                XmlSourceOrigin.PROJECT -> ownerProject.matches(owner)
                XmlSourceOrigin.AAR -> ownerAar.matches(owner)
            }
            val segments = path.split('/')
            if (!validOwner || path.length > 2048 || segments.takeLast(2) != fields[2].split('/').drop(1) ||
                path.any { it == '\\' || it == ':' || it.isISOControl() } ||
                segments.any { it.isEmpty() || it == "." || it == ".." } ||
                (origin == XmlSourceOrigin.AAR && path != fields[2])
            ) return null
            val line = fields[5].toIntOrNull()?.takeIf { it > 0 } ?: return null
            return XmlSourceTag(origin, owner, path, fields[2], line)
        }
    }
}

internal fun findXmlSourceTag(view: View): XmlSourceLocation? {
    val resources = view.resources
    val app = view.context.applicationInfo
    if (app.flags and ApplicationInfo.FLAG_DEBUGGABLE == 0) return null
    val pkg = app.packageName
    return try {
        val key = resources.getIdentifier(TAG_ID, "id", pkg)
        if (key == 0) return null
        val tag = XmlSourceTag.parse(view.getTag(key)) ?: return null
        val source = resources.getIdentifier(tag.apkPath.substringAfterLast('/').removeSuffix(".xml"), "layout", pkg)
        if (source == 0 || (Build.VERSION.SDK_INT >= 29 && view.sourceLayoutResId != source)) return null
        val value = TypedValue()
        resources.getValue(source, value, true)
        if (value.string?.toString() != tag.apkPath) return null
        XmlSourceLocation(resources.getResourceName(source), tag.origin, tag.owner, tag.sourcePath, tag.line)
    } catch (_: Resources.NotFoundException) { null }
}
