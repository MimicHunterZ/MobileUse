package io.github.mimichunterz.mobileuse.flutter

import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class FlutterEditorTest {
    @Test
    fun rejectsOldAdaptorAfterFlutterClearsTheTargetOrSwitchesClients() {
        val old = "AB"
        val replacement = String(old.toCharArray())
        assertTrue(matchesFlutterEditor("FRAMEWORK_CLIENT", 1, old, 1, old))
        assertFalse(matchesFlutterEditor("NO_TARGET", 0, old, 1, old))
        assertFalse(matchesFlutterEditor("VIRTUAL_DISPLAY_PLATFORM_VIEW", 1, old, 1, old))
        assertFalse(matchesFlutterEditor("FRAMEWORK_CLIENT", 2, old, 1, old))
        assertFalse(matchesFlutterEditor("FRAMEWORK_CLIENT", 1, replacement, 1, old))
    }
}
