package io.github.mimichunterz.mobileuse.flutter;

import io.flutter.embedding.engine.plugins.FlutterPlugin;

public final class MobileUsePlugin implements FlutterPlugin {
    private final FlutterPlugin bridge = new MobileUseFlutter(this);

    @Override public void onAttachedToEngine(FlutterPluginBinding binding) {
        bridge.onAttachedToEngine(binding);
    }

    @Override public void onDetachedFromEngine(FlutterPluginBinding binding) {
        bridge.onDetachedFromEngine(binding);
    }
}
