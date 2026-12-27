package io.github.mimichunterz.mobileuse.sdk

import android.widget.LinearLayout
import android.widget.TextView
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import io.github.mimichunterz.mobileuse.core.NodeAdapter
import io.github.mimichunterz.mobileuse.core.NodeAdapterRunner
import io.github.mimichunterz.mobileuse.core.NodeMetadataBuilder
import io.github.mimichunterz.mobileuse.core.NodeRegistry
import io.github.mimichunterz.mobileuse.core.RectPx
import io.github.mimichunterz.mobileuse.core.SnapshotContext
import io.github.mimichunterz.mobileuse.core.TraversalContext
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ViewProviderTest {
    private class Item(val name: String, val nested: List<Item>)

    @Test
    fun keepsNativeChildrenInLayoutOrderThenVisitsNestedAdapterItems() {
        val group = Item("group", listOf(Item("first", emptyList()), Item("second", emptyList())))
        val parent = object : NodeAdapter<LinearLayout> {
            override val targetType = LinearLayout::class.java
            override fun describe(target: LinearLayout, builder: NodeMetadataBuilder) = Unit
            override fun children(target: LinearLayout) = listOf(target.getChildAt(0), group)
        }
        val item = object : NodeAdapter<Item> {
            override val targetType = Item::class.java
            override fun describe(target: Item, builder: NodeMetadataBuilder) {
                builder.text = target.name
            }
            override fun children(target: Item) = target.nested
        }
        val text = object : NodeAdapter<TextView> {
            override val targetType = TextView::class.java
            override fun describe(target: TextView, builder: NodeMetadataBuilder) = Unit
        }
        val adapters = NodeAdapterRunner(listOf(parent, item, text))
        val provider = ViewProvider(emptyList(), adapters)
        ActivityScenario.launch(ActionsActivity::class.java).use { scenario ->
            scenario.onActivity { activity ->
                val layout = LinearLayout(activity)
                for (id in listOf(android.R.id.text1, android.R.id.text2)) {
                    layout.addView(TextView(activity).apply {
                        this.id = id
                        this.text = "native"
                        hint = "hint"
                        contentDescription = "label"
                    })
                }
                layout.getChildAt(0).z = 5f
                activity.setContentView(layout)
            }
            InstrumentationRegistry.getInstrumentation().waitForIdleSync()
            scenario.onActivity { activity ->
                val view = activity.findViewById<TextView>(android.R.id.text1)
                val ctx = SnapshotContext(NodeRegistry(), true, null, adapters) { true }
                val decor = activity.window.decorView
                val screen = RectPx(0, 0, decor.width, decor.height)
                val traversal = TraversalContext(screen, screen, null, 1f, null, emptyList()) { child, next ->
                    provider.dispatch(child, ctx, next, null, null, null)
                }
                val root = requireNotNull(provider.snapshot(view.parent, ctx, traversal))
                val children = requireNotNull(root.children)
                assertEquals(listOf("text1", "text2", null), children.map { it.testId })
                assertNull(children.first().text)
                assertNull(children.first().label)
                assertNull(children.first().hint)
                assertEquals("group", children.last().text)
                assertEquals(listOf("first", "second"), children.last().children?.map { it.text })
                assertNull(children.last().children?.first()?.children)
            }
        }
    }
}
