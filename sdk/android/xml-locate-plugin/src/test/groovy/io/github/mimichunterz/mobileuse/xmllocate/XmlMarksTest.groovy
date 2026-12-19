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
        assertTrue(result.contains('|2"/>'))
        def unmarked = result.replaceAll(/<tag android:id="@id\/mobileuse_locate_xml_source" android:value="MUSE_XML_1[^"]*"\/>/, '')
            .replace('></Button>', '/>')
        assertEquals(layout, unmarked)
    }

    @Test void leavesBindingAndUnsupportedInflaterDirectivesUnchanged() {
        assertNull(mark("<layout ${NS}><data/><TextView android:text=\"@{model.name}\"/></layout>"))
        assertNull(mark("<TextView ${NS} android:text=\"@&#123;model.name}\"/>"))
        assertNull(mark("<TextView ${NS} android:tag=\"layout/example_0\"/>"))
        assertNull(mark("<fragment ${NS} />"))
    }

    @Test void recordsLayoutAliasAndReservedKeysEvenOutsideNamedIdFile() {
        Set aliases = [] as Set
        Set reserved = [] as Set
        XmlMarks.recordDeclarations('<resources><item type="layout" name="test_screen">@layout/replacement</item></resources>'.bytes,
            true, aliases, reserved)
        assertEquals(['test_screen'] as Set, aliases)
        assertTrue(reserved.isEmpty())
        XmlMarks.recordDeclarations("<Button ${NS} android:id=\"@+id/mobileuse_locate_xml_source\"/>".bytes, false, aliases, reserved)
        assertTrue(reserved.contains(XmlMarks.ID))
        reserved.clear()
        XmlMarks.recordDeclarations("<Button ${NS} android:id=\"@+id/mobileuse_locate_xml_&#115;ource\"/>".bytes, false, aliases, reserved)
        assertTrue(reserved.contains(XmlMarks.ID))
        reserved.clear()
        XmlMarks.recordDeclarations('<resources><item type="id" name="mobileuse_locate_xml_&#115;ource"/></resources>'.bytes,
            true, aliases, reserved)
        assertTrue(reserved.contains(XmlMarks.ID))
    }

    private static String mark(String layout) {
        byte[] bytes = XmlMarks.mark(layout.getBytes('UTF-8'), 'project', ':app', 'src/main/' + LAYOUT, LAYOUT)
        return bytes == null ? null : new String(bytes, 'UTF-8')
    }
}
