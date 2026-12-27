package io.github.mimichunterz.mobileuse.demo;

import io.github.mimichunterz.mobileuse.core.MobileUseContext;
import io.github.mimichunterz.mobileuse.core.UiService;
import io.github.mimichunterz.mobileuse.sdk.UiCapture;
import io.github.mimichunterz.mobileuse.sdk.UiModule;

// Keep construction of the SDK's Kotlin-internal implementation in the test APK.
final class TestUiService {
    static UiService create(MobileUseContext context) {
        return new UiModule(new UiCapture(context));
    }
}
