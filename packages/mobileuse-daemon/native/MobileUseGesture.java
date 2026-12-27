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

public final class MobileUseGesture extends MobileUseTouch {
    private final ArrayList<Contact> active = new ArrayList<>();
    private long downTime;
    private double deadline;
    private double lastSend;
    private boolean started;

    private MobileUseGesture() throws ReflectiveOperationException {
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
        if (remaining <= 0 || !waitFor((int) Math.ceil(Math.min(delay, remaining))) || now() >= deadline)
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
        inject(MotionEvent.obtain(downTime, SystemClock.uptimeMillis(), action, count,
                properties, positions, 0, 0, 1, 1, 0, 0, InputDevice.SOURCE_TOUCHSCREEN, 0));
        lastSend = now();
    }

    private void reportContacts() throws JSONException {
        if (active.isEmpty()) {
            System.out.println("idle");
            return;
        }
        JSONArray contacts = new JSONArray().put(downTime);
        for (Contact contact : active) {
            contacts.put(new JSONArray().put(contact.properties.id).put(contact.coords.x).put(contact.coords.y));
        }
        System.out.println("contacts " + contacts);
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
        double nextMove = anchor + FRAME_MS;
        while (true) {
            double current = now();
            double remaining = target - previous - (current - anchor);
            double delay = moving && remaining > FRAME_MS
                    ? Math.min(nextMove - current, remaining) : remaining;
            check(Math.max(0, delay));
            double sample = now();
            double time = Math.min(target, previous + (sample - anchor));
            boolean changed = false;
            for (Contact contact : active) changed |= contact.advance(time);
            if (changed || (moveOnly && time >= target)) send(MotionEvent.ACTION_MOVE);
            if (time >= target) return;
            nextMove = sample + FRAME_MS;
        }
    }

    private void play(JSONArray frames) throws Exception {
        double start = now();
        double anchor = start;
        double previous = 0;
        for (int i = 0; i < frames.length(); i++) {
            JSONObject frame = frames.getJSONObject(i);
            double time = frame.getDouble("time");
            advance(previous, time, anchor, frame.optBoolean("moveOnly"));
            update(time, frame.getJSONArray("up"), frame.getJSONArray("segments"));
            // A blocked progress pipe must not extend the measured touch lifetime.
            anchor = lastSend;
            System.out.println("frame " + i + " " + (anchor - start));
            previous = time;
        }
        if (!active.isEmpty()) throw new IllegalStateException("Unreleased gesture contacts");
        System.out.println("sent");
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

    public static void main(String[] args) throws Exception {
        MobileUseGesture gesture = new MobileUseGesture();
        BufferedReader reader = new BufferedReader(new InputStreamReader(System.in));
        JSONArray data = new JSONArray(reader.readLine());
        if (args.length == 1 && "cancel".equals(args[0])) {
            gesture.recover(data);
            return;
        }
        // Revalidation and delivery of continue must consume the same remaining budget.
        double ready = now();
        System.out.println("ready");
        String command = reader.readLine();
        if (command == null || !command.startsWith("continue ")) return;
        try {
            gesture.deadline = ready + Double.parseDouble(command.substring("continue ".length()));
            gesture.play(data);
        } catch (InterruptedException interrupted) {
            gesture.cancel();
            System.out.println(gesture.started ? "released" : "expired");
        } catch (Exception error) {
            gesture.cancel();
            System.out.println("failed_released");
            throw error;
        }
    }
}
