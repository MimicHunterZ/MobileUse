package fixture;

import android.app.Application;
import android.content.Context;
import android.content.pm.ApplicationInfo;
import io.github.mimichunterz.mobileuse.sdk.MobileUseSdk;
import java.io.File;

public class Probe extends Application {
    private File sentinel;

    @Override protected void attachBaseContext(Context context) {
        super.attachBaseContext(context);
        sentinel = new File(getCodeCacheDir(), "mobileuse-eval/sentinel");
        if (!sentinel.mkdirs()) throw new AssertionError("Cannot seed Eval cache");
    }

    @Override public void registerActivityLifecycleCallbacks(ActivityLifecycleCallbacks callbacks) {
        if (callbacks.getClass().getName().startsWith("io.github.mimichunterz.mobileuse.")) {
            throw new AssertionError("Unexpected foreground tracking");
        }
        super.registerActivityLifecycleCallbacks(callbacks);
    }

    @Override public void onCreate() {
        super.onCreate();
        if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) throw new AssertionError();
        // AndroidX Startup has already run. Exercise the direct entry point too.
        MobileUseSdk.INSTANCE.init(this);
        if (!sentinel.isDirectory()) throw new AssertionError("Eval cache cleared");
        android.util.Log.i("FixtureProbe", "Non-debug init skipped");
    }
}
