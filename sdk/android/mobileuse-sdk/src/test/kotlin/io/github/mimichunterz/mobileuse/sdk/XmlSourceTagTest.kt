package io.github.mimichunterz.mobileuse.sdk

import io.github.mimichunterz.mobileuse.protocol.XmlSourceOrigin
import java.util.Base64
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class XmlSourceTagTest {
    private val apk = "res/layout-land/example.xml"
    private fun encode(value: String) = Base64.getUrlEncoder().withoutPadding().encodeToString(value.encodeToByteArray())
    private fun marker(origin: String, owner: String, path: String, line: String = "17") =
        "MUSE_XML_1|$origin|$apk|${encode(owner)}|${encode(path)}|$line"

    @Test fun projectAndAarOriginsAreNotConfusedWithApkPaths() {
        val source = "build/generated/res/layout-land/example.xml"
        assertEquals(XmlSourceTag(XmlSourceOrigin.PROJECT, ":app", source, apk, 17),
            XmlSourceTag.parse(marker("project", ":app", source)))
        assertEquals(XmlSourceTag(XmlSourceOrigin.AAR, "demo:widgets:1.0", apk, apk, 17),
            XmlSourceTag.parse(marker("aar", "demo:widgets:1.0", apk)))
    }

    @Test fun absentAndUntrustedMarkersAreIgnored() {
        listOf(null, 23, "MUSE_XML_1|project", "MUSE_XML_1|project|$apk|!|!|17", "x".repeat(8193),
            marker("project", ":app", "../res/layout-land/example.xml"),
            marker("project", ":app", "/res/layout-land/example.xml"),
            marker("project", ":app", "res/layout-land/other.xml"),
            marker("project", ":app", "res/notlayout-land/example.xml"),
            marker("project", ":app", "C:/res/layout-land/example.xml"),
            marker("project", "demo:widgets:1.0", apk),
            marker("aar", "demo:widgets:1.0", "another/$apk"),
            marker("project", ":app", apk, "0"),
        ).forEach { assertNull(XmlSourceTag.parse(it), it.toString()) }
    }
}
