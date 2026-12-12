package io.github.mimichunterz.mobileuse.sdk

import io.github.mimichunterz.mobileuse.core.RectPx
import io.github.mimichunterz.mobileuse.protocol.OffscreenDirection
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertNull

class TreeLogicTest {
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
}
