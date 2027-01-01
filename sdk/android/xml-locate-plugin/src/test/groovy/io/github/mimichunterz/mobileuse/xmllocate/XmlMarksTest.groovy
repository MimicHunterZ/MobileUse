package io.github.mimichunterz.mobileuse.xmllocate

import org.junit.Test
import static org.junit.Assert.*

class XmlMarksTest {
    private static final String NS = 'xmlns:android="http://schemas.android.com/apk/res/android"'
    private static final String LAYOUT = 'res/layout/test_screen.xml'

    @Test void addsOnlyAKeyedTagAtTheOriginalOpeningLine() {
        String layout = """<LinearLayout ${NS}>
    <Button
        android:text="keep text"
        android:tag="keep original"/>
</LinearLayout>"""
        def result = mark(layout)
        assertTrue(result.contains('android:tag="keep original"'))
        assertTrue(result.contains('android:text="keep text"'))
        assertTrue(result.contains('|2|'))
        def unmarked = result.replaceAll(/<tag android:id="@id\/mobileuse_locate_xml_source" android:value="MOBILEUSE_XML_2[^"]*"\/>/, '')
            .replace('></Button>', '/>')
        assertEquals(layout, unmarked)
    }

    @Test void largeResourcesRetainDeclarationAndCollisionEvidence() {
        String padding = '<!--' + ('a' * (5 * 1024 * 1024)) + '-->'
        assertTrue(mark("${padding}\n<TextView ${NS}/>").contains('|2'))
        Set reserved = [] as Set
        XmlMarks.recordDeclarations(new ByteArrayInputStream(("${padding}<resources><item type=\"id\" name=\"${XmlMarks.ID}\"/></resources>").bytes),
            true, [] as Set, reserved)
        assertTrue(reserved.contains(XmlMarks.ID))
    }

    @Test void recognizesReservedIdInStyleItemText() {
        def xml = '<resources><style name="Example"><item name="android:id">@+id/mobileuse_locate_xml_&#115;ource</item></style></resources>'
        Set reserved = [] as Set
        XmlMarks.recordDeclarations(new ByteArrayInputStream(xml.bytes), true, [] as Set, reserved)
        assertTrue(reserved.contains(XmlMarks.ID))
    }

    @Test void leavesBindingAndUnsupportedInflaterDirectivesUnchanged() {
        assertNull(mark("<layout ${NS}><data/><TextView android:text=\"@{model.name}\"/></layout>"))
        assertNull(mark("<TextView ${NS} android:text=\"@&#123;model.name}\"/>"))
        assertNull(mark("<TextView ${NS} android:tag=\"layout/example_0\"/>"))
        assertNull(mark("<fragment ${NS} />"))
    }

    @Test void matchesOpeningsInDocumentOrderIncludingRootAndInflaterDirectives() {
        String xml = """<?xml version="1.0"?>
<LinearLayout ${NS}>
    <!-- <TextView/> -->
    <include layout="@layout/other"/>
    <view class="custom.View"
        android:contentDescription="2 > 1"/>
</LinearLayout>""".replace('\n', '\r\n')
        def tagged = mark(xml)
        assertEquals(2, tagged.count('MOBILEUSE_XML_2|'))
        assertFalse(tagged.contains('|1|'))
        assertTrue(tagged.contains('|2|'))
        assertTrue(tagged.contains('|5|'))
        assertTrue(tagged.contains('<include layout="@layout/other"/>'))
        assertTrue(tagged.contains('android:contentDescription="2 > 1">'))
    }

    @Test void rejectsTheWholeLayoutWhenALaterTagIsUnsafe() {
        for (def child : ['<fragment/>', '<View xmlns:android="urn:other"/>',
                          '<foreign:View xmlns:foreign="urn:other"/>',
                          '<TextView android:text="@=&#123;model.name}"/>']) {
            assertNull(mark("<LinearLayout ${NS}><Button/>${child}</LinearLayout>"))
        }
    }

    @Test void recordsLayoutAliasAndReservedKeysEvenOutsideNamedIdFile() {
        Set aliases = [] as Set
        Set reserved = [] as Set
        XmlMarks.recordDeclarations(new ByteArrayInputStream('<resources><item type="layout" name="test_screen">@layout/replacement</item></resources>'.bytes),
            true, aliases, reserved)
        assertEquals(['test_screen'] as Set, aliases)
        assertTrue(reserved.isEmpty())
        XmlMarks.recordDeclarations(new ByteArrayInputStream("<Button ${NS} android:id=\"@+id/mobileuse_locate_xml_source\"/>".bytes), false, aliases, reserved)
        assertTrue(reserved.contains(XmlMarks.ID))
        reserved.clear()
        XmlMarks.recordDeclarations(new ByteArrayInputStream("<Button ${NS} android:id=\"@+id/mobileuse_locate_xml_&#115;ource\"/>".bytes), false, aliases, reserved)
        assertTrue(reserved.contains(XmlMarks.ID))
        reserved.clear()
        XmlMarks.recordDeclarations(new ByteArrayInputStream('<resources><item type="id" name="mobileuse_locate_xml_&#115;ource"/></resources>'.bytes),
            true, aliases, reserved)
        assertTrue(reserved.contains(XmlMarks.ID))
    }

    private static String mark(String layout) {
        byte[] bytes = XmlMarks.mark(layout.getBytes('UTF-8'), 'project', ':app', 'src/main/' + LAYOUT, LAYOUT)
        return bytes == null ? null : new String(bytes, 'UTF-8')
    }
}
