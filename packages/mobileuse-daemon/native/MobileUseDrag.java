import android.os.SystemClock;
import android.system.ErrnoException;
import android.view.InputDevice;
import android.view.MotionEvent;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;

public final class MobileUseDrag extends MobileUseTouch {
    private long downTime;
    private float x;
    private float y;

    private MobileUseDrag() throws ReflectiveOperationException {
    }

    private void send(int action, float nextX, float nextY) throws ReflectiveOperationException, IOException {
        MotionEvent event = MotionEvent.obtain(downTime, SystemClock.uptimeMillis(), action,
                nextX, nextY, action == MotionEvent.ACTION_UP ? 0f : 1f, 1f, 0, 1f, 1f, 0, 0);
        event.setSource(InputDevice.SOURCE_TOUCHSCREEN);
        inject(event);
        x = nextX;
        y = nextY;
    }

    private boolean move(float toX, float toY, int duration)
            throws ReflectiveOperationException, IOException, ErrnoException {
        float fromX = x, fromY = y;
        long start = SystemClock.uptimeMillis();
        long end = start + duration;
        while (true) {
            long remaining = end - SystemClock.uptimeMillis();
            if (remaining <= 0) break;
            if (!waitFor((int) Math.min(FRAME_MS, remaining))) return false;
            long now = SystemClock.uptimeMillis();
            if (now >= end) break;
            float fraction = (now - start) / (float) duration;
            send(MotionEvent.ACTION_MOVE, fromX + (toX - fromX) * fraction,
                    fromY + (toY - fromY) * fraction);
        }
        // A synchronous MOVE can outlast both the deadline and a pending cancellation.
        if (!waitFor(0)) return false;
        send(MotionEvent.ACTION_MOVE, toX, toY);
        return true;
    }

    private void drag(float toX, float toY, int hold, int duration, int pause)
            throws ReflectiveOperationException, IOException, ErrnoException {
        boolean complete = false;
        downTime = SystemClock.uptimeMillis();
        try {
            send(MotionEvent.ACTION_DOWN, x, y);
            complete = waitFor(hold) && move(toX, toY, duration) && waitFor(pause);
        } finally {
            send(MotionEvent.ACTION_UP, x, y);
            System.out.println(complete ? "sent" : "released");
        }
    }

    public static void main(String[] args) throws Exception {
        MobileUseDrag touch = new MobileUseDrag();
        touch.x = Float.parseFloat(args[0]);
        touch.y = Float.parseFloat(args[1]);
        float toX = Float.parseFloat(args[2]), toY = Float.parseFloat(args[3]);
        int hold = Integer.parseInt(args[4]);
        int duration = Integer.parseInt(args[5]);
        int pause = Integer.parseInt(args[6]);
        System.out.println("ready");
        if (!"continue".equals(new BufferedReader(new InputStreamReader(System.in)).readLine())) return;
        touch.drag(toX, toY, hold, duration, pause);
    }
}
