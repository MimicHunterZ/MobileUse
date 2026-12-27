import android.os.Build;
import android.system.ErrnoException;
import android.system.Os;
import android.system.OsConstants;
import android.system.StructPollfd;
import android.view.InputEvent;
import android.view.MotionEvent;

import java.io.FileDescriptor;
import java.io.IOException;
import java.lang.reflect.Method;

abstract class MobileUseTouch {
    private static final int WAIT_FOR_FINISH = 2;
    static final int FRAME_MS = 16;
    private final Object manager;
    private final Method inject;
    private final StructPollfd[] input = {new StructPollfd()};

    MobileUseTouch() throws ReflectiveOperationException {
        String name = Build.VERSION.SDK_INT >= 34 ? "InputManagerGlobal" : "InputManager";
        Class<?> type = Class.forName("android.hardware.input." + name);
        manager = type.getMethod("getInstance").invoke(null);
        inject = type.getMethod("injectInputEvent", InputEvent.class, int.class);
        input[0].fd = FileDescriptor.in;
        input[0].events = (short) OsConstants.POLLIN;
    }

    final void inject(MotionEvent event) throws ReflectiveOperationException, IOException {
        try {
            if (!Boolean.TRUE.equals(inject.invoke(manager, event, WAIT_FOR_FINISH))) {
                throw new IOException("Touch injection rejected");
            }
        } finally {
            event.recycle();
        }
    }

    final boolean waitFor(int ms) throws ErrnoException {
        return Os.poll(input, ms) == 0;
    }
}
