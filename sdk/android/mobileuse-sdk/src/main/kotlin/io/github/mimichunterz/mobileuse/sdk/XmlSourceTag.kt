package io.github.mimichunterz.mobileuse.sdk

import android.content.pm.ApplicationInfo
import android.content.res.Resources
import android.os.Build
import android.util.TypedValue
import android.view.View
import io.github.mimichunterz.mobileuse.protocol.XmlSourceLocation
import io.github.mimichunterz.mobileuse.protocol.XmlSourceOrigin
import java.util.zip.CRC32

private val origins = XmlSourceOrigin.values()
private const val TAG_ID = "mobileuse_locate_xml_source"
private val apkLayout = Regex("res/layout(?:-[a-zA-Z0-9+_-]+)?/[a-z][a-z0-9_]*\\.xml")
private val ownerProject = Regex(":(?:[a-zA-Z0-9_.-]+(?::[a-zA-Z0-9_.-]+)*)?")
private val ownerAar = Regex("[a-zA-Z0-9_.-]+:[a-zA-Z0-9_.-]+:[a-zA-Z0-9_.+-]+")

internal data class XmlSourceTag(val origin: XmlSourceOrigin, val owner: String, val sourcePath: String, val apkPath: String, val line: Int) {
    companion object {
        fun parse(value: Any?): XmlSourceTag? {
            if (value !is String || value.length > 8192) return null
            val fields = value.split('|', limit = 8)
            if (fields.size != 7 || fields[0] != "MOBILEUSE_XML_2" || !apkLayout.matches(fields[2])) return null
            val payload = value.substringBeforeLast('|')
            val checksum = CRC32().apply { update(payload.encodeToByteArray()) }.value
            if (fields[6] != checksum.toString()) return null
            val origin = origins.firstOrNull { it.wireValue == fields[1] } ?: return null
            fun decode(encoded: String): String? = try {
                decodeBase64Url(encoded)?.decodeToString(throwOnInvalidSequence = true)
            } catch (_: java.nio.charset.CharacterCodingException) { null }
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

        private fun decodeBase64Url(input: String): ByteArray? {
            var end = input.length
            while (end > 0 && input[end - 1] == '=') end--
            val pad = input.length - end
            if (pad > 2 || (pad > 0 && input.length % 4 != 0)) return null
            val rem = end % 4
            if (rem == 1) return null
            val out = ByteArray((end / 4) * 3 + if (rem > 0) rem - 1 else 0)
            var outIdx = 0
            var acc = 0
            var bits = 0
            for (i in 0 until end) {
                val c = input[i]
                val v = when {
                    c in 'A'..'Z' -> c.code - 'A'.code
                    c in 'a'..'z' -> c.code - 'a'.code + 26
                    c in '0'..'9' -> c.code - '0'.code + 52
                    c == '-' -> 62
                    c == '_' -> 63
                    else -> return null
                }
                acc = (acc shl 6) or v
                bits += 6
                if (bits >= 8) {
                    bits -= 8
                    out[outIdx++] = (acc ushr bits).toByte()
                    acc = acc and ((1 shl bits) - 1)
                }
            }
            if (bits > 0 && acc != 0) return null
            return out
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
