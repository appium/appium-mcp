package io.appium.mcp.workflow;

import android.app.Activity;
import android.app.AlertDialog;
import android.os.Bundle;
import android.text.Editable;
import android.text.TextWatcher;
import android.view.GestureDetector;
import android.view.MotionEvent;
import java.util.Locale;
import android.widget.*;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import org.json.JSONObject;

public class WorkflowActivity extends Activity {
    private final LinkedHashMap<String, String> state = new LinkedHashMap<>();
    private LinearLayout rows;
    private ScrollView scroll;

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        state.put("route", "None");
        state.put("scrolled", "no");
        state.put("name", "Guest");
        state.put("alerts", "off");
        state.put("cancelled", "no");
        home();
        persist();
    }

    private void persist() {
        try (FileOutputStream out = openFileOutput("state.json", MODE_PRIVATE)) {
            out.write(new JSONObject(state).toString().getBytes(StandardCharsets.UTF_8));
        } catch (Exception failure) { throw new IllegalStateException(failure); }
    }

    private void page(String title) {
        scroll = new ScrollView(this);
        rows = new LinearLayout(this);
        rows.setOrientation(LinearLayout.VERTICAL);
        scroll.addView(rows);
        setContentView(scroll);
        TextView heading = new TextView(this);
        heading.setText(title);
        rows.addView(heading);
    }

    private Button button(String title, Runnable action) {
        Button button = new Button(this);
        button.setAllCaps(false);
        button.setText(title);
        button.setOnClickListener(v -> action.run());
        rows.addView(button);
        return button;
    }

    private void home() {
        page("Travel preferences");
        button("City search", this::citySearch);
        Button pass = button("Travel pass", () -> {});
        GestureDetector detector = new GestureDetector(this, new GestureDetector.SimpleOnGestureListener() {
            @Override public boolean onDown(MotionEvent event) { return true; }
            @Override public boolean onDoubleTapEvent(MotionEvent event) {
                if (event.getActionMasked() == MotionEvent.ACTION_UP) {
                    state.put("favorite", "Travel pass");
                    persist();
                    page("Favorite saved");
                    button("Done", WorkflowActivity.this::home);
                }
                return true;
            }
        });
        pass.setOnTouchListener((v, event) -> detector.onTouchEvent(event));
        button("Routes", () -> {
            page("Routes");
            scroll.setOnScrollChangeListener((v, x, y, oldX, oldY) -> {
                if (y > 100 && state.get("scrolled").equals("no")) {
                    state.put("scrolled", "yes");
                    persist();
                }
            });
            for (int i = 1; i <= 30; i++) {
                String route = "Route " + i;
                Button item = button(route, () -> {
                    state.put("route", route);
                    persist();
                    home();
                });
                item.setOnLongClickListener(v -> {
                    confirm("Pin " + route + "?", () -> {
                        String key = getFileStreamPath("reject-pin").exists() ? "rejectedPin" : "pinned";
                        state.put(key, route);
                        home();
                    });
                    return true;
                });
            }
        });
        button("Profile", () -> {
            page("Profile");
            EditText field = new EditText(this);
            field.setSingleLine(true);
            field.setContentDescription("Display name");
            field.setText(state.get("name"));
            rows.addView(field);
            button("Save", () -> confirm("Save display name?", () -> {
                state.put("name", field.getText().toString());
                home();
            }));
        });
        button("Notifications", () -> {
            page("Notifications");
            Switch toggle = new Switch(this);
            toggle.setText("Trip alerts");
            toggle.setChecked(state.get("alerts").equals("on"));
            rows.addView(toggle);
            button("Apply", () -> confirm("Apply alerts?", () -> {
                state.put("alerts", toggle.isChecked() ? "on" : "off");
                home();
            }));
        });
    }

    private void citySearch() {
        page("City search");
        EditText input = new EditText(this);
        input.setContentDescription("Search cities");
        input.setSingleLine(true);
        rows.addView(input);
        input.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
            @Override public void afterTextChanged(Editable e) {}
            @Override public void onTextChanged(CharSequence s, int start, int before, int count) {
                String query = s.toString();
                while (rows.getChildCount() > 2) rows.removeViewAt(2);
                if (query.isEmpty()) return;
                for (String city : new String[]{"Oslo Central", "Oslo Airport", "Paris Central", "Berlin Central"}) {
                    if (city.toLowerCase(Locale.ROOT).contains(query.toLowerCase(Locale.ROOT))) {
                        button(city, () -> {
                            state.put("query", query);
                            state.put("city", city);
                            persist();
                            page(city);
                        });
                    }
                }
            }
        });
    }

    private void confirm(String title, Runnable apply) {
        new AlertDialog.Builder(this).setTitle(title)
            .setNegativeButton("Cancel", (d, which) -> {
                state.put("cancelled", "yes");
                persist();
            })
            .setPositiveButton("Confirm", (d, which) -> {
                apply.run();
                persist();
            }).show();
    }
}
