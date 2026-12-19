package io.github.mimichunterz.mobileuse.xmllocate

import java.nio.ByteBuffer
import java.nio.charset.StandardCharsets
import java.util.regex.Pattern
import javax.xml.XMLConstants
import javax.xml.parsers.DocumentBuilderFactory
import org.w3c.dom.Element
import org.xml.sax.InputSource
import org.xml.sax.SAXException
import org.xml.sax.helpers.DefaultHandler

/** Only inject a standard LayoutInflater keyed tag; leave all existing XML bytes untouched. */
final class XmlMarks {
    static final String ID = 'mobileuse_locate_xml_source'
    private static final String NS = 'http://schemas.android.com/apk/res/android'
    private static final Pattern TOKEN = Pattern.compile('<!--[\\s\\S]*?-->|<!\\[CDATA\\[[\\s\\S]*?\\]\\]>|<\\?[\\s\\S]*?\\?>|</?[a-zA-Z_][^\\s/>]*(?:[^>\'"<]|\'[^\']*\'|"[^"]*")*>')
    private static final Set<String> DIRECTIVES = ['include', 'merge', 'requestFocus', 'tag'] as Set
    private static final Set<String> UNSUPPORTED = ['layout', 'data', 'fragment', 'blink'] as Set

    static final int MAX_XML_BYTES = 4 * 1024 * 1024

    static void recordDeclarations(byte[] content, boolean isValues, Set<String> aliases, Set<String> reserved) {
        if (content.length > MAX_XML_BYTES) throw new IOException('Android resource exceeds probe limit')
        String source = StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(content)).toString()
        if (source.contains(ID)) reserved.add(ID)
        if (!isValues && !source.contains('&#')) return
        Element root = parse(source)
        def elements = root.getElementsByTagName('*')
        for (int i = -1; i < elements.length; i++) {
            def el = i < 0 ? root : elements.item(i)
            if (isValues && (el.tagName == 'layout' || (el.tagName == 'item' && el.getAttribute('type') == 'layout'))) {
                aliases.add(el.getAttribute('name'))
            }
            for (int j = 0; j < el.attributes.length; j++) {
                if (el.attributes.item(j).nodeValue.contains(ID)) reserved.add(ID)
            }
        }
    }

    private static Element parse(String raw) {
        def factory = DocumentBuilderFactory.newInstance()
        factory.namespaceAware = true
        factory.setFeature('http://apache.org/xml/features/disallow-doctype-decl', true)
        factory.setAttribute(XMLConstants.ACCESS_EXTERNAL_DTD, '')
        factory.setAttribute(XMLConstants.ACCESS_EXTERNAL_SCHEMA, '')
        def parser = factory.newDocumentBuilder()
        parser.setErrorHandler(new DefaultHandler() {
            @Override void error(org.xml.sax.SAXParseException error) { throw error }
            @Override void fatalError(org.xml.sax.SAXParseException error) { throw error }
        })
        return parser.parse(new InputSource(new StringReader(raw))).documentElement
    }

    static byte[] mark(byte[] source, String origin, String owner, String path, String apkPath) {
        if (source.length > 1024 * 1024) return null
        String raw = StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(source)).toString()
        if (raw.contains('@{') || raw.contains('@={') || raw.contains(ID)) return null
        Element root = parse(raw)
        if (root.lookupNamespaceURI('android') != NS) return null

        def elements = root.getElementsByTagName('*')
        List<Element> ordered = [root]
        for (int i = 0; i < elements.length; i++) ordered.add((Element)elements.item(i))
        if (ordered.any { it.namespaceURI != null || UNSUPPORTED.contains(it.tagName) ||
            it.lookupNamespaceURI('android') != NS || (0..<it.attributes.length).any { index -> it.attributes.item(index).nodeValue.contains('@{') || it.attributes.item(index).nodeValue.contains('@={') } ||
            it.getAttributeNS(NS, 'tag') ==~ /layout(?:-[^\/]+)?\/.+_[0-9]+/ }) return null

        def matcher = TOKEN.matcher(raw)
        List patches = []
        int elementIndex = 0
        int line = 1
        int offset = 0
        def encoder = Base64.urlEncoder.withoutPadding()
        String packed = [encoder.encodeToString(owner.getBytes(StandardCharsets.UTF_8)),
                         encoder.encodeToString(path.getBytes(StandardCharsets.UTF_8))].join('|')
        while (matcher.find()) {
            String token = matcher.group()
            if (token.startsWith('</') || token.startsWith('<!') || token.startsWith('<?')) continue
            if (elementIndex == ordered.size()) return null
            def el = ordered[elementIndex++]
            def actualName = token.substring(1).takeWhile { !(it in [' ', '\r', '\n', '\t', '/', '>']) }
            if (actualName != el.tagName) return null
            while (offset < matcher.start()) {
                if (raw.charAt(offset) == '\r' || raw.charAt(offset) == '\n' && (offset == 0 || raw.charAt(offset - 1) != '\r')) line++
                offset++
            }
            if (DIRECTIVES.contains(el.tagName)) continue
            String tag = "<tag android:id=\"@id/${ID}\" android:value=\"MUSE_XML_1|${origin}|${apkPath}|${packed}|${line}\"/>"
            int end = matcher.end()
            patches.add(token.endsWith('/>') ? [end - 2, end, ">${tag}</${el.tagName}>"] : [end, end, tag])
        }
        if (elementIndex != ordered.size() || patches.isEmpty()) return null
        def edited = new StringBuilder(raw)
        patches.reverseEach { edit -> edited.replace((int)edit[0], (int)edit[1], edit[2].toString()) }
        return edited.toString().getBytes(StandardCharsets.UTF_8)
    }
}
