package io.github.mimichunterz.mobileuse.e2e.locate;

import android.app.Activity;
import android.os.Bundle;
import android.util.Log;
import android.view.View;
import android.widget.LinearLayout;
import android.widget.TextView;

public final class LocateFixtureActivity extends Activity {
    @Override protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        LinearLayout root = (LinearLayout) getLayoutInflater().inflate(R.layout.locate_fixture, null);
        View business = root.findViewWithTag("business");
        business.setId(R.id.business_key);
        if (!"retained".equals(business.getTag(R.id.business_key))) {
            throw new AssertionError("Business tag was lost");
        }
        business.setOnClickListener(view -> Log.i("LocateFixture",
            "click " + view.getTag() + " " + view.getTag(R.id.business_key)));
        if (getIntent().getBooleanExtra("corruptMarker", false)) {
            View declared = root.findViewById(R.id.locate_xml_label);
            int key = getResources().getIdentifier("mobileuse_locate_xml_source", "id", getPackageName());
            if (key == 0 || declared.getTag(key) == null) {
                throw new AssertionError("Expected an actual tag from the build before corrupting it");
            }
            String marker = (String) declared.getTag(key);
            String corrupted = marker.replace("|4|", "|4000|");
            if (marker.equals(corrupted)) throw new AssertionError("Missing declaration line");
            declared.setTag(key, corrupted);
        }
        TextView dynamic = new TextView(this);
        dynamic.setId(R.id.locate_xml_label);
        dynamic.setText("Created in code");
        root.addView(dynamic);
        setContentView(root);
    }
}
