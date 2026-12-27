package io.github.mimichunterz.mobileuse.demo

import android.app.Application
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import io.github.mimichunterz.mobileuse.core.ForegroundTracker
import io.github.mimichunterz.mobileuse.core.MobileUseContext
import io.github.mimichunterz.mobileuse.core.NodeAdapter
import io.github.mimichunterz.mobileuse.core.NodeProvider
import io.github.mimichunterz.mobileuse.core.NodeRegistry
import io.github.mimichunterz.mobileuse.core.RequestContext
import io.github.mimichunterz.mobileuse.demo.debug.CaseScenarioActivity
import io.github.mimichunterz.mobileuse.protocol.RawNode
import io.github.mimichunterz.mobileuse.protocol.UiGetTreeParams
import java.util.ServiceLoader
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.runners.Parameterized

@RunWith(Parameterized::class)
class CatalogSnapshotTest(
    private val id: String,
    private val compose: Boolean,
    private val markers: List<String>,
) {
    companion object {
        @JvmStatic
        @Parameterized.Parameters(name = "{0}")
        fun scenes(): List<Array<Any>> {
            val test = InstrumentationRegistry.getInstrumentation()
            val catalog = test.targetContext.assets.open("scenarios.json").bufferedReader().use { JSONArray(it.readText()) }
            val markers = test.context.assets.open("catalog.json").bufferedReader().use { JSONObject(it.readText()) }
            val scenes = (0 until catalog.length()).map { catalog.getJSONObject(it) }.filter { it.getBoolean("report") }
            assertEquals(markers.keys().asSequence().toSet(), scenes.map { it.getString("id") }.toSet())
            return scenes.map { scene ->
                val id = scene.getString("id")
                val expected = markers.getJSONArray(id)
                arrayOf(id, scene.getString("toolkit") == "compose", (0 until expected.length()).map { expected.getString(it) })
            }
        }
    }

    @Test
    fun capturesInitialStateWithTheRealViewAndComposeProviders() {
        val test = InstrumentationRegistry.getInstrumentation()
        val app = test.targetContext.applicationContext as Application
        val tracker = ForegroundTracker()
        val service = TestUiService.create(
            MobileUseContext(
                app,
                tracker,
                ServiceLoader.load(NodeProvider::class.java, app.classLoader).sortedByDescending { it.priority },
                ServiceLoader.load(NodeAdapter::class.java, app.classLoader).toList(),
            ),
        )
        app.registerActivityLifecycleCallbacks(tracker)
        try {
            val intent = CaseScenarioActivity.intent(app, id)
            ActivityScenario.launch<CaseScenarioActivity>(intent).use {
                test.waitForIdleSync()
                val snapshot = runBlocking {
                    service.getTree(UiGetTreeParams(afterInput = true), RequestContext(NodeRegistry(), { true }))
                }
                val page = snapshot.pages.orEmpty().single { it.simpleName == "CaseScenarioActivity" }
                val pending = ArrayDeque<RawNode>(snapshot.roots)
                val nodes = mutableListOf<RawNode>()
                while (pending.isNotEmpty()) {
                    val node = pending.removeFirst()
                    nodes.add(node)
                    pending.addAll(node.children.orEmpty())
                }
                assertTrue(id, nodes.any { it.id == page.rootId })
                assertTrue(id, nodes.any { it.text?.contains(id) == true })
                if (compose) assertTrue(id, nodes.any { it.origin == "compose" })
                val fields = nodes.flatMap { listOfNotNull(it.testId, it.label, it.text) }.toSet()
                assertEquals(id, emptyList<String>(), markers - fields)
            }
        } finally {
            app.unregisterActivityLifecycleCallbacks(tracker)
        }
    }
}
