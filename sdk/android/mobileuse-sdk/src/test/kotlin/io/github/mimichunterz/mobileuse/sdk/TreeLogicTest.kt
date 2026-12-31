package io.github.mimichunterz.mobileuse.sdk

import android.content.Context
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import androidx.coordinatorlayout.widget.CoordinatorLayout
import io.github.mimichunterz.mobileuse.core.MobileUseException
import io.github.mimichunterz.mobileuse.core.NodeAdapter
import io.github.mimichunterz.mobileuse.core.NodeAdapterRunner
import io.github.mimichunterz.mobileuse.core.NodeMetadataBuilder
import io.github.mimichunterz.mobileuse.core.NodeRegistry
import io.github.mimichunterz.mobileuse.core.RectPx
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.NodeState
import io.github.mimichunterz.mobileuse.protocol.OffscreenDirection
import io.github.mimichunterz.mobileuse.protocol.PageNode
import io.github.mimichunterz.mobileuse.protocol.RawNode
import io.github.mimichunterz.mobileuse.protocol.Rect
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class TreeLogicTest {
    @Test
    fun countsAdapterChildOccurrencesAcrossSharedParents() {
        class Group(val children: List<Any>)
        val adapter = object : NodeAdapter<Group> {
            override val targetType = Group::class.java
            override fun describe(target: Group, builder: NodeMetadataBuilder) = Unit
            override fun children(target: Group) = target.children
        }
        val provider = ViewProvider(emptyList(), NodeAdapterRunner(listOf(adapter)))
        val item = Any()
        val group = Group(listOf(item))
        provider.checkAdapterChild(Group(listOf(group)), item) { true }
        val duplicate = assertFailsWith<MobileUseException> {
            provider.checkAdapterChild(Group(listOf(group, group)), item) { true }
        }
        assertEquals(ErrorCode.AMBIGUOUS, duplicate.code)
    }

    @Test
    fun adapterMembershipChecksCyclesByIdentityAndSupportsDeepChainsAndCancellation() {
        class Group(val children: MutableList<Any> = mutableListOf()) {
            override fun equals(other: Any?) = other is Group
            override fun hashCode() = 0
        }
        val adapter = object : NodeAdapter<Group> {
            override val targetType = Group::class.java
            override fun describe(target: Group, builder: NodeMetadataBuilder) = Unit
            override fun children(target: Group) = target.children
        }
        val provider = ViewProvider(emptyList(), NodeAdapterRunner(listOf(adapter)))
        val leaf = Any()
        val root = Group()
        var end = root
        repeat(5000) {
            end = Group().also { end.children.add(it) }
        }
        end.children.add(root)
        end.children.add(leaf)
        provider.checkAdapterChild(root, leaf) { true }
        val absent = assertFailsWith<MobileUseException> {
            provider.checkAdapterChild(root, Any()) { true }
        }
        assertEquals(ErrorCode.NOT_HITTABLE, absent.code)
        var remaining = 50
        val cancelled = assertFailsWith<MobileUseException> {
            provider.checkAdapterChild(root, leaf) { --remaining > 0 }
        }
        assertEquals(ErrorCode.TIMEOUT, cancelled.code)
    }

    @Test
    fun checksNodeAndPageOccurrencesWithoutCountingReferencesToRoots() {
        val child = RawNode(
            2, "Child", "Child", bounds = Rect(0.0, 0.0, 5.0, 5.0),
            state = NodeState(true), actions = emptyList(), origin = "view",
        )
        val tree = listOf(child.copy(id = 1, children = listOf(child)))
        val pages = listOf(PageNode(3, "Page", "Page", rootId = 1, children = listOf(PageNode(4, "Child", "Child", 2))))
        val verified = mutableListOf<Int>()
        checkUniqueTargets(listOf(2, 4, 1, 2), tree, pages, { true }) { verified.add(it) }
        assertEquals(listOf(2, 4, 1), verified)
        val duplicate = assertFailsWith<MobileUseException> {
            checkUniqueTargets(listOf(2), tree + child, pages, { true }) { error("Ambiguous target") }
        }
        assertEquals(ErrorCode.AMBIGUOUS, duplicate.code)
        val detached = assertFailsWith<MobileUseException> {
            checkUniqueTargets(listOf(1, 5), tree, pages, { true }) { verified.add(it) }
        }
        assertEquals(ErrorCode.NOT_HITTABLE, detached.code)
        val expired = assertFailsWith<MobileUseException> {
            checkUniqueTargets(listOf(5), tree, pages, { true }) { throw MobileUseException(ErrorCode.STALE_REF, "Released") }
        }
        assertEquals(ErrorCode.STALE_REF, expired.code)
    }

    @Test
    fun pageResolvesMountedRootAndKeepsOnlyItsAncestors() {
        val registry = NodeRegistry()
        val root = Any()
        val child = PageCollector.Page(Any(), root, emptyList())
        val other = PageCollector.Page(Any(), Any(), emptyList())
        val parent = PageCollector.Page(Any(), null, listOf(other, child))
        assertNull(parent.resolve(registry))

        val id = registry.idFor(root)
        val page = requireNotNull(parent.resolve(registry))
        assertNull(page.rootId)
        assertEquals(id, page.children?.single()?.rootId)
        assertEquals(page.id, registry.maxIssuedId)
        assertNull(registry.existingIdFor(other.owner))
    }

    @Test
    fun drawOrderSortsByAscendingZThenOriginalIndex() {
        // Child 0 has higher z (e.g. elevated FAB), child 1 and 2 share z=0, child 3 has negative z
        val order = ViewProvider.orderIndicesByDrawZ(floatArrayOf(8f, 0f, 0f, -2f))
        assertContentEquals(intArrayOf(3, 1, 2, 0), order)
    }

    @Test
    fun drawOrderPreservesIndexOrderWhenAllZEqual() {
        val order = ViewProvider.orderIndicesByDrawZ(floatArrayOf(0f, 0f, 0f))
        assertContentEquals(intArrayOf(0, 1, 2), order)
    }

    @Test
    fun offscreenDirectionUsesRefRectAccurately() {
        // Screen / scroll viewport: [0, 100, 1080, 1800]
        assertEquals(
            OffscreenDirection.ABOVE,
            RectPx(10, 0, 100, 100).directionFrom(RectPx(0, 100, 1080, 1800)),
        )
        assertEquals(
            OffscreenDirection.BELOW,
            RectPx(10, 1800, 100, 1900).directionFrom(RectPx(0, 100, 1080, 1800)),
        )
        assertEquals(
            OffscreenDirection.LEFT,
            RectPx(-100, 200, 0, 300).directionFrom(RectPx(0, 100, 1080, 1800)),
        )
        assertEquals(
            OffscreenDirection.RIGHT,
            RectPx(1080, 200, 1200, 300).directionFrom(RectPx(0, 100, 1080, 1800)),
        )
        assertNull(
            RectPx(100, 200, 300, 400).directionFrom(RectPx(0, 100, 1080, 1800)),
        )
    }

    @Test
    fun a11yFallbackValueFollowsExpectedPriority() {
        // view.stateDescription > info.stateDescription > info.rangeInfo > ProgressBar default
        assertEquals(
            "view-state",
            A11ySupport.resolveFallbackValue("view-state", "info-state", "5/10", "50/100"),
        )
        assertEquals(
            "info-state",
            A11ySupport.resolveFallbackValue(null, "info-state", "5/10", "50/100"),
        )
        assertEquals(
            "5/10",
            A11ySupport.resolveFallbackValue(null, null, "5/10", "50/100"),
        )
        assertEquals(
            "50/100",
            A11ySupport.resolveFallbackValue(null, null, null, "50/100"),
        )
        assertNull(
            A11ySupport.resolveFallbackValue(null, null, null, null),
        )
    }

    @Test
    fun customTouchHandlingExcludesCoordinatorLayoutDispatchWithoutHidingSubclassesOrCustomViews() {
        class PlainCoordinatorSubclass(context: Context) : CoordinatorLayout(context)
        class TouchInterceptingCoordinator(context: Context) : CoordinatorLayout(context) {
            override fun onTouchEvent(ev: MotionEvent): Boolean = true
        }
        class DispatchInterceptingCoordinator(context: Context) : CoordinatorLayout(context) {
            override fun dispatchTouchEvent(ev: MotionEvent): Boolean = true
        }
        class CustomTouchBlocker(context: Context) : ViewGroup(context) {
            override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) = Unit
            override fun onTouchEvent(event: MotionEvent): Boolean = true
        }

        // Simulate Android runtime where android.* framework classes live in BootClassLoader
        // while AndroidX and app classes live in the app ClassLoader.
        val isAndroidFramework: (Class<*>) -> Boolean = { it.name.startsWith("android.") }
        assertFalse(ViewProvider.hasCustomTouchHandling(CoordinatorLayout::class.java, isAndroidFramework))
        assertFalse(ViewProvider.hasCustomTouchHandling(PlainCoordinatorSubclass::class.java, isAndroidFramework))
        assertTrue(ViewProvider.hasCustomTouchHandling(TouchInterceptingCoordinator::class.java, isAndroidFramework))
        assertTrue(ViewProvider.hasCustomTouchHandling(DispatchInterceptingCoordinator::class.java, isAndroidFramework))
        assertTrue(ViewProvider.hasCustomTouchHandling(CustomTouchBlocker::class.java, isAndroidFramework))
        assertFalse(ViewProvider.hasCustomTouchHandling(View::class.java, isAndroidFramework))
    }
}
