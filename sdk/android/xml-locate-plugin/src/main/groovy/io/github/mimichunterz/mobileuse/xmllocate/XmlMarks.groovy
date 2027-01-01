package io.github.mimichunterz.mobileuse.xmllocate

import java.nio.ByteBuffer
import java.nio.charset.StandardCharsets
import java.util.regex.Matcher
import java.util.regex.Pattern
import java.util.zip.CRC32
import javax.xml.XMLConstants
import javax.xml.parsers.DocumentBuilderFactory
import javax.xml.parsers.SAXParserFactory
import org.w3c.dom.Element
import org.w3c.dom.NodeList
import org.xml.sax.Attributes
import org.xml.sax.InputSource
import org.xml.sax.helpers.DefaultHandler

/** Only inject a standard LayoutInflater keyed tag; leave all existing XML bytes untouched. */
final class XmlMarks {
    static final String ID = 'mobileuse_locate_xml_source'
    private static final String NS = 'http://schemas.android.com/apk/res/android'
    private static final Pattern TOKEN = Pattern.compile('<!--[\\s\\S]*?-->|<!\\[CDATA\\[[\\s\\S]*?\\]\\]>|<\\?[\\s\\S]*?\\?>|<(/?[a-zA-Z_][^\\s/>]*)(?:[^>\'"<]|\'[^\']*\'|"[^"]*")*>')
    private static final Pattern NEWLINE = Pattern.compile(/\r\n?|\n/)
    private static final Set<String> DIRECTIVES = ['include', 'merge', 'requestFocus', 'tag'] as Set
    private static final Set<String> UNSUPPORTED = ['layout', 'data', 'fragment', 'blink'] as Set

    static void recordDeclarations(InputStream content, boolean isValues, Set<String> aliases, Set<String> reserved) {
        def factory = SAXParserFactory.newInstance()
        factory.setFeature('http://apache.org/xml/features/disallow-doctype-decl', true)
        def parser = factory.newSAXParser()
        parser.setProperty(XMLConstants.ACCESS_EXTERNAL_DTD, '')
        parser.setProperty(XMLConstants.ACCESS_EXTERNAL_SCHEMA, '')
        parser.parse(content, new DefaultHandler() {
            private String tail = ''

            @Override void characters(char[] chars, int start, int length) {
                if (!isValues || reserved.contains(ID)) return
                String text = tail + new String(chars, start, length)
                if (text.contains(ID)) reserved.add(ID)
                tail = text.takeRight(ID.length() - 1)
            }

            @Override void startElement(String uri, String localName, String name, Attributes attrs) {
                tail = ''
                if (isValues && (name == 'layout' || (name == 'item' && attrs.getValue('type') == 'layout'))) {
                    aliases.add(attrs.getValue('name'))
                }
                for (int i = 0; i < attrs.length; i++) {
                    if (attrs.getValue(i).contains(ID)) reserved.add(ID)
                }
            }
        })
    }

    static void checkDeclarations(InputStream original, byte[] effective) {
        byte[] source = original.bytes
        if (Arrays.equals(source, effective)) return
        def before = new OpeningTags(decode(source))
        def after = new OpeningTags(decode(effective))
        while (before.next()) {
            if (!after.next() || before.line != after.line) throw new IOException('Layout declarations moved during transformation')
        }
        if (after.next()) throw new IOException('Layout declarations added during transformation')
    }

    private static final class OpeningTags {
        private final Matcher tokens
        private final Matcher breaks
        private boolean more
        String name
        int line = 1

        OpeningTags(String xml) {
            tokens = TOKEN.matcher(xml)
            breaks = NEWLINE.matcher(xml)
            more = breaks.find()
        }

        boolean next() {
            while (tokens.find()) {
                name = tokens.group(1)
                if (name == null || name.startsWith('/')) continue
                while (more && breaks.start() < tokens.start()) {
                    line++
                    more = breaks.find()
                }
                return true
            }
            return false
        }

        int end() { tokens.end() }
    }

    private static String decode(byte[] source) {
        return StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(source)).toString()
    }

    private static NodeList parseElements(String raw) {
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
        return parser.parse(new InputSource(new StringReader(raw))).getElementsByTagName('*')
    }

    static byte[] mark(byte[] source, String origin, String owner, String path, String apkPath) {
        String raw = decode(source)
        if (raw.contains('@{') || raw.contains('@={') || raw.contains(ID)) return null
        def elements = parseElements(raw)
        def tags = new OpeningTags(raw)
        def edited = new StringBuilder(raw.length())
        int copied = 0
        int elementIndex = 0
        def encoder = Base64.urlEncoder.withoutPadding()
        String packed = [encoder.encodeToString(owner.getBytes(StandardCharsets.UTF_8)),
                         encoder.encodeToString(path.getBytes(StandardCharsets.UTF_8))].join('|')
        while (tags.next()) {
            Element el = elements.item(elementIndex++)
            if (el == null || el.tagName != tags.name) return null
            if (el.namespaceURI != null || el.lookupNamespaceURI('android') != NS ||
                UNSUPPORTED.contains(el.tagName) || el.getAttributeNS(NS, 'tag') ==~ /layout(?:-[^\/]+)?\/.+_[0-9]+/) return null
            for (int i = 0; i < el.attributes.length; i++) {
                String value = el.attributes.item(i).nodeValue
                if (value.contains('@{') || value.contains('@={')) return null
            }
            if (DIRECTIVES.contains(el.tagName)) continue
            String payload = "MOBILEUSE_XML_2|${origin}|${apkPath}|${packed}|${tags.line}"
            def crc = new CRC32()
            crc.update(payload.getBytes(StandardCharsets.UTF_8))
            String tag = "<tag android:id=\"@id/${ID}\" android:value=\"${payload}|${crc.value}\"/>"
            int end = tags.end()
            boolean empty = raw.startsWith('/>', end - 2)
            edited.append(raw, copied, empty ? end - 2 : end)
            if (empty) edited.append('>')
            edited.append(tag)
            if (empty) edited.append('</').append(el.tagName).append('>')
            copied = end
        }
        if (elementIndex != elements.length || copied == 0) return null
        return edited.append(raw, copied, raw.length()).toString().getBytes(StandardCharsets.UTF_8)
    }
}
