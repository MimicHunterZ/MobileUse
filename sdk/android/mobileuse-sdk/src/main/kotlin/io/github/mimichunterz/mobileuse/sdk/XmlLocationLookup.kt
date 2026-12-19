package io.github.mimichunterz.mobileuse.sdk

import android.content.res.Resources
import android.os.Build
import android.util.TypedValue
import android.view.View
import io.github.mimichunterz.mobileuse.protocol.LocationUnavailable
import io.github.mimichunterz.mobileuse.protocol.UiLocateResult
import io.github.mimichunterz.mobileuse.protocol.XmlLocation
import org.xmlpull.v1.XmlPullParser
import org.xmlpull.v1.XmlPullParserException
import java.io.IOException

internal fun locateXml(view: View, checkActive: () -> Unit): UiLocateResult {
    findXmlSourceTag(view)?.let { return it }
    if (Build.VERSION.SDK_INT < 29) return LocationUnavailable("No XML source tag; system lookup requires Android API 29+")
    val source = view.sourceLayoutResId
    if (source == 0) return LocationUnavailable("View has no inflation layout")
    val resources = view.resources
    val resource = try { resources.getResourceName(source) } catch (_: Resources.NotFoundException) {
        return LocationUnavailable("Inflation resource is not available")
    }
    val value = TypedValue()
    try { resources.getValue(source, value, true) } catch (_: Resources.NotFoundException) {
        return XmlLocation(resource)
    }
    val path = value.string?.toString()
    val line = if (view.id == View.NO_ID || path == null) null else try {
        resources.getLayout(source).use { xml ->
            val mayBeInflationRoot = (view.parent as? View)?.sourceLayoutResId != source
            var mergedRoot = false
            var unique: Int? = null
            while (xml.next() != XmlPullParser.END_DOCUMENT) {
                checkActive()
                if (xml.eventType != XmlPullParser.START_TAG) continue
                if (xml.depth == 1) mergedRoot = xml.name == "merge"
                if (xml.name == "tag" || xml.name == "requestFocus" || xml.name == "merge") continue
                if (xml.getAttributeResourceValue("http://schemas.android.com/apk/res/android", "id", View.NO_ID) != view.id) continue
                // <include android:id> replaces the included root's live ID after inflation.
                if (unique != null || xml.name == "include" || (mayBeInflationRoot && xml.depth != if (mergedRoot) 2 else 1)) return@use null
                unique = xml.lineNumber
            }
            unique?.takeIf { it > 0 }
        }
    } catch (_: Resources.NotFoundException) { null } catch (_: XmlPullParserException) { null } catch (_: IOException) { null }
    return XmlLocation(resource, path, line)
}
