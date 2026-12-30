import android.os.SystemClock;
import android.system.ErrnoException;
import android.view.InputDevice;
import android.view.MotionEvent;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.util.ArrayList;

public final class MobileUseGesture {
    private final MobileUseTouch touch;
    private final long id;
    private final boolean immediate;
    private final ArrayList<Contact> active = new ArrayList<>();
    private long downTime;
    private double deadline;
    private double lastSend;
    private boolean started;

    private MobileUseGesture(MobileUseTouch touch, long id, boolean immediate) {
        this.touch = touch;
        this.id = id;
        this.immediate = immediate;
    }

    private void reply(String message) {
        System.out.println(id + " " + message);
    }

    private static final class Contact {
        final MotionEvent.PointerProperties properties = new MotionEvent.PointerProperties();
        final MotionEvent.PointerCoords coords = new MotionEvent.PointerCoords();
        double start, end;
        float x, y, endX, endY;

        Contact(int id, float x, float y) {
            properties.id = id;
            properties.toolType = MotionEvent.TOOL_TYPE_FINGER;
            coords.pressure = 1;
            coords.size = 0.1f;
            coords.x = x;
            coords.y = y;
        }

        void segment(double time, JSONArray values) throws JSONException {
            start = time;
            x = coords.x;
            y = coords.y;
            end = values.getDouble(3);
            endX = (float) values.getDouble(4);
            endY = (float) values.getDouble(5);
        }

        boolean advance(double time) {
            double fraction = (time - start) / (end - start);
            float nextX = time >= end ? endX : (float) (x + ((double) endX - x) * fraction);
            float nextY = time >= end ? endY : (float) (y + ((double) endY - y) * fraction);
            boolean changed = nextX != coords.x || nextY != coords.y;
            coords.x = nextX;
            coords.y = nextY;
            return changed;
        }
    }

    private static double now() {
        return System.nanoTime() / 1_000_000.0;
    }

    private void check(double delay) throws ErrnoException, InterruptedException {
        double remaining = deadline - now();
        if (remaining <= 0 || !touch.waitFor((int) Math.ceil(Math.min(delay, remaining))) || now() >= deadline)
            throw new InterruptedException();
    }

    private void send(int action) throws Exception {
        int count = active.size();
        MotionEvent.PointerProperties[] properties = new MotionEvent.PointerProperties[count];
        MotionEvent.PointerCoords[] positions = new MotionEvent.PointerCoords[count];
        for (int index = 0; index < count; index++) {
            Contact contact = active.get(index);
            properties[index] = contact.properties;
            positions[index] = contact.coords;
        }
        long eventTime = immediate && action != MotionEvent.ACTION_CANCEL ? downTime : SystemClock.uptimeMillis();
        touch.inject(MotionEvent.obtain(downTime, eventTime, action, count,
                properties, positions, 0, 0, 1, 1, 0, 0, InputDevice.SOURCE_TOUCHSCREEN, 0));
        lastSend = now();
    }

    private void reportContacts() throws JSONException {
        if (active.isEmpty()) {
            reply("idle");
            return;
        }
        JSONArray contacts = new JSONArray().put(downTime);
        for (Contact contact : active) {
            contacts.put(new JSONArray().put(contact.properties.id).put(contact.coords.x).put(contact.coords.y));
        }
        reply("contacts " + contacts);
    }

    private int indexOf(int id) {
        for (int i = 0; i < active.size(); i++)
            if (active.get(i).properties.id == id) return i;
        return -1;
    }

    private void update(double time, JSONArray up, JSONArray segments) throws Exception {
        for (int i = 0; i < up.length(); i++) {
            check(0);
            int index = indexOf(up.getInt(i));
            active.get(index).coords.pressure = 0;
            send(active.size() == 1 ? MotionEvent.ACTION_UP :
                    MotionEvent.ACTION_POINTER_UP | (index << MotionEvent.ACTION_POINTER_INDEX_SHIFT));
            active.remove(index);
            reportContacts();
        }
        for (int i = 0; i < segments.length(); i++) {
            JSONArray segment = segments.getJSONArray(i);
            int id = segment.getInt(0);
            int index = indexOf(id);
            if (index >= 0) {
                active.get(index).segment(time, segment);
                continue;
            }
            check(0);
            Contact next = new Contact(id, (float) segment.getDouble(1), (float) segment.getDouble(2));
            next.segment(time, segment);
            index = active.size();
            if (index == 0) downTime = SystemClock.uptimeMillis();
            active.add(next);
            // Publishing the recovery state can block until after cancellation.
            try {
                reportContacts();
                check(0);
            } catch (Exception error) {
                active.remove(index);
                throw error;
            }
            started = true;
            send(index == 0 ? MotionEvent.ACTION_DOWN :
                    MotionEvent.ACTION_POINTER_DOWN | (index << MotionEvent.ACTION_POINTER_INDEX_SHIFT));
        }
    }

    private void advance(double previous, double target, double anchor, boolean moveOnly) throws Exception {
        boolean moving = false;
        for (Contact contact : active)
            moving |= contact.x != contact.endX || contact.y != contact.endY;
        double nextMove = anchor + MobileUseTouch.FRAME_MS;
        while (true) {
            double current = now();
            double remaining = target - previous - (current - anchor);
            double delay = moving && remaining > MobileUseTouch.FRAME_MS
                    ? Math.min(nextMove - current, remaining) : remaining;
            check(Math.max(0, delay));
            double sample = now();
            double time = Math.min(target, previous + (sample - anchor));
            boolean changed = false;
            for (Contact contact : active) changed |= contact.advance(time);
            if (changed || (moveOnly && time >= target)) send(MotionEvent.ACTION_MOVE);
            if (time >= target) return;
            nextMove = sample + MobileUseTouch.FRAME_MS;
        }
    }

    private void secondTap(BufferedReader reader) throws Exception {
        check(0);
        reply("next");
        double remaining = deadline - now();
        if (remaining <= 0 || touch.waitFor((int) Math.ceil(remaining))
                || !(id + " next").equals(reader.readLine())) throw new InterruptedException();
    }

    private void play(JSONArray frames, boolean doubleTap, boolean endCancel, BufferedReader reader) throws Exception {
        double start = now();
        double anchor = start;
        double previous = 0;
        for (int i = 0; i < frames.length(); i++) {
            JSONObject frame = frames.getJSONObject(i);
            double time = frame.getDouble("time");
            double priorSend = lastSend;
            if (!immediate || time > previous) advance(previous, time, anchor, frame.optBoolean("moveOnly"));
            if (doubleTap && i == 2) secondTap(reader);
            if (endCancel && i == frames.length() - 1) {
                check(0);
                cancel();
                reportContacts();
            } else {
                update(time, frame.getJSONArray("up"), frame.getJSONArray("segments"));
            }
            // A synthetic hold boundary has no event. Start its movement after the wait.
            anchor = lastSend == priorSend ? now() : lastSend;
            reply("frame " + i + " " + (anchor - start));
            check(0);
            previous = time;
        }
        if (!active.isEmpty()) throw new IllegalStateException("Unreleased gesture contacts");
        reply("sent");
    }

    private void cancel() throws Exception {
        if (active.isEmpty()) return;
        for (Contact contact : active) contact.coords.pressure = 0;
        send(MotionEvent.ACTION_CANCEL);
        active.clear();
    }

    private void recover(JSONArray contacts) throws Exception {
        downTime = contacts.getLong(0);
        for (int i = 1; i < contacts.length(); i++) {
            JSONArray contact = contacts.getJSONArray(i);
            active.add(new Contact(contact.getInt(0), (float) contact.getDouble(1), (float) contact.getDouble(2)));
        }
        cancel();
        System.out.println("released");
    }

    private boolean execute(JSONObject plan, BufferedReader reader) throws Exception {
        JSONArray frames = plan.getJSONArray("frames");
        boolean doubleTap = "doubletap".equals(plan.getString("action"));
        boolean endCancel = "cancel".equals(plan.optString("endAction"));
        double ready = now();
        reply("ready");
        String command = reader.readLine();
        String prefix = id + " continue ";
        if (command == null || !command.startsWith(prefix)) return false;
        deadline = ready + Double.parseDouble(command.substring(prefix.length()));
        try {
            play(frames, doubleTap, endCancel, reader);
            return true;
        } catch (InterruptedException interrupted) {
            cancel();
            reply(started ? "released" : "expired");
            return false;
        } catch (Exception error) {
            cancel();
            reply("failed_released");
            throw error;
        }
    }

    public static void main(String[] args) throws Exception {
        MobileUseTouch touch = new MobileUseTouch();
        BufferedReader reader = new BufferedReader(new InputStreamReader(System.in));
        if (args.length == 1 && "cancel".equals(args[0])) {
            new MobileUseGesture(touch, 0, false).recover(new JSONArray(reader.readLine()));
            return;
        }
        String line;
        long id = 0;
        while ((line = reader.readLine()) != null) {
            JSONObject plan = new JSONObject(line);
            if (plan.getLong("id") != ++id) throw new IllegalArgumentException("Unexpected request ID");
            String action = plan.getString("action");
            boolean immediate = "tap".equals(action) || "doubletap".equals(action);
            if (!new MobileUseGesture(touch, id, immediate).execute(plan, reader)) return;
        }
    }
}
