package io.github.mimichunterz.mobileuse.core

import io.github.mimichunterz.mobileuse.protocol.ExtValue
import io.github.mimichunterz.mobileuse.protocol.HostExtensions
import io.github.mimichunterz.mobileuse.protocol.NodeState
import io.github.mimichunterz.mobileuse.protocol.RawNode
import io.github.mimichunterz.mobileuse.protocol.Rect
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlin.test.assertSame

class NodeAdapterRunnerTest {
    private interface Taggable
    private open class BaseWidget(val title: String) : Taggable
    private class SubWidget(title: String) : BaseWidget(title)
    private class InterfaceOnlyWidget : Taggable

    @Test
    fun extensionUpdatesShareOneBuilderAndKeepPublishedValuesIndependent() {
        val metadata = NodeMetadataBuilder()
        val items = mutableListOf<ExtValue>(ExtValue.String("first"))
        assertNull(metadata.buildExtensions())
        assertSame(metadata, metadata.putExt("value", ExtValue.Bool(true)).putExtArray("items", items))
        items.clear()
        val published = requireNotNull(metadata.buildExtensions())
        assertSame(metadata, metadata.putExt("value", false).putExtObject("extra") { put("a", 1) })
        assertEquals(ExtValue.Bool(true), published.entries["value"])
        assertEquals(ExtValue.Array(listOf(ExtValue.String("first"))), published.entries["items"])
        assertNull(published.entries["extra"])
        assertEquals(ExtValue.Bool(false), metadata.buildExtensions()?.entries?.get("value"))
        assertFailsWith<IllegalArgumentException> { metadata.putExt("bad", Double.NaN) }
        assertNull(metadata.buildExtensions()?.entries?.get("bad"))
    }

    @Test
    fun resolvesMostSpecificAdapterAcrossClassSuperclassAndInterface() {
        val baseAdapter = object : NodeAdapter<BaseWidget> {
            override val targetType = BaseWidget::class.java
            override fun describe(target: BaseWidget, builder: NodeMetadataBuilder) {
                builder.role = "base"
                builder.text = target.title
                builder.putExt("tier", "base")
            }

            override fun children(target: BaseWidget): List<Any> = listOf("base-child")
        }
        val subAdapter = object : NodeAdapter<SubWidget> {
            override val targetType = SubWidget::class.java
            override fun describe(target: SubWidget, builder: NodeMetadataBuilder) {
                builder.role = "sub"
                builder.text = target.title
                builder.putExt("tier", "sub")
            }

            override fun children(target: SubWidget): List<Any> = listOf("sub-child")
        }
        val ifaceAdapter = object : NodeAdapter<Taggable> {
            override val targetType = Taggable::class.java
            override fun describe(target: Taggable, builder: NodeMetadataBuilder) {
                builder.role = "taggable"
            }
        }

        val runner = NodeAdapterRunner(listOf(ifaceAdapter, baseAdapter, subAdapter))

        val exactMeta = requireNotNull(runner.describe(SubWidget("vip")))
        assertEquals("sub", exactMeta.role)
        assertEquals(ExtValue.String("sub"), exactMeta.ext?.entries?.get("tier"))
        assertEquals(listOf<Any>("sub-child"), runner.children(SubWidget("vip")))

        // Unregistered subclass inherits nearest registered superclass adapter before interface adapter
        class GrandChildWidget(title: String) : BaseWidget(title)
        val inheritedMeta = requireNotNull(runner.describe(GrandChildWidget("grand")))
        assertEquals("base", inheritedMeta.role)
        assertEquals(ExtValue.String("base"), inheritedMeta.ext?.entries?.get("tier"))

        val ifaceMeta = requireNotNull(runner.describe(InterfaceOnlyWidget()))
        assertEquals("taggable", ifaceMeta.role)
        assertNull(ifaceMeta.ext)
        assertEquals(emptyList(), runner.children(InterfaceOnlyWidget()))

        assertNull(runner.describe("unmatched"))
        assertEquals(emptyList(), runner.children("unmatched"))
    }

    @Test
    fun buildsTypedHostExtensionsAndDeduplicatesLabelMatchingText() {
        class CardAdapter : NodeAdapter<BaseWidget> {
            override val targetType = BaseWidget::class.java
            override fun describe(target: BaseWidget, builder: NodeMetadataBuilder) {
                builder.role = "card"
                builder.text = target.title
                builder.label = target.title
                builder.hint = "tap"
                builder.value = "active"
                builder.testId = "card-1"
                builder.putExt("name", target.title)
                builder.putExt("enabled", true)
                builder.putExt("rank", 3)
                builder.putExt("timestamp", 9_007_199_254_740_991L)
                builder.putExt("score", 4.5)
                builder.putExtNull("note")
                builder.putExtArray("tags", listOf(ExtValue.String("a"), ExtValue.Int(2)))
                builder.putExtObject("meta") {
                    put("nested", true)
                }
            }
        }

        val runner = NodeAdapterRunner(listOf(CardAdapter()))
        val resolved = requireNotNull(runner.describe(BaseWidget("Hello")))
        assertEquals("card", resolved.role)
        assertEquals("Hello", resolved.text)
        assertNull(resolved.label)
        assertEquals("tap", resolved.hint)
        assertEquals("active", resolved.value)
        assertEquals("card-1", resolved.testId)
        assertEquals("adapter:CardAdapter", resolved.source)

        val expectedExt = HostExtensions.build {
            put("name", "Hello")
            put("enabled", true)
            put("rank", 3)
            put("timestamp", 9_007_199_254_740_991L)
            put("score", 4.5)
            putNull("note")
            putArray("tags", listOf(ExtValue.String("a"), ExtValue.Int(2)))
            putObject("meta") {
                put("nested", true)
            }
        }
        assertEquals(expectedExt, resolved.ext)
    }

    @Test
    fun customNodeProviderCanUseSnapshotContextAdaptersOrBuildHostExtensionsDirectly() {
        val adapter = object : NodeAdapter<BaseWidget> {
            override val targetType = BaseWidget::class.java
            override fun describe(target: BaseWidget, builder: NodeMetadataBuilder) {
                builder.role = "custom-card"
                builder.text = target.title
                builder.putExt("sourceKind", "adapter")
            }
        }
        val ctx = SnapshotContext(
            registry = NodeRegistry(),
            includeHidden = true,
            trace = null,
            adapters = NodeAdapterRunner(listOf(adapter)),
            isCallerActive = { true },
        )

        val viaAdapter = requireNotNull(ctx.adapters.describe(BaseWidget("A")))
        val directExt = HostExtensions.build { put("canvasLayer", 2) }
        val node = RawNode(
            id = 1,
            className = "Custom",
            simpleName = "Custom",
            role = viaAdapter.role,
            text = viaAdapter.text,
            bounds = Rect(0.0, 0.0, 10.0, 10.0),
            state = NodeState(enabled = true),
            actions = emptyList(),
            origin = "custom-canvas",
            source = viaAdapter.source,
            ext = viaAdapter.ext,
        )
        assertEquals(ExtValue.String("adapter"), node.ext?.entries?.get("sourceKind"))
        val directNode = node.copy(ext = directExt)
        assertEquals(ExtValue.Int(2), directNode.ext?.entries?.get("canvasLayer"))
    }
}
