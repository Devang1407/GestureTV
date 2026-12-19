package dev.gesturetv.receiver;

import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * The only commands the receiver will act on. Mirrors the bridge allowlist in
 * src/commands.js (names, scancodes, key layout labels, keycodes, repeat guards).
 */
final class Commands {
    static final class Spec {
        final int scancode;       // Linux input scancode for raw evdev injection
        final String layoutLabel; // label the TV key layout must map the scancode to
        final int keycode;        // Android KEYCODE_* for the `input keyevent` fallback
        final int repeatGuardMs;  // identical commands closer than this are duplicates

        Spec(int scancode, String layoutLabel, int keycode, int repeatGuardMs) {
            this.scancode = scancode;
            this.layoutLabel = layoutLabel;
            this.keycode = keycode;
            this.repeatGuardMs = repeatGuardMs;
        }
    }

    static final Map<String, Spec> ALL;

    static {
        Map<String, Spec> m = new LinkedHashMap<>();
        m.put("up", new Spec(103, "DPAD_UP", 19, 60));
        m.put("down", new Spec(108, "DPAD_DOWN", 20, 60));
        m.put("left", new Spec(105, "DPAD_LEFT", 21, 60));
        m.put("right", new Spec(106, "DPAD_RIGHT", 22, 60));
        m.put("select", new Spec(96, "DPAD_CENTER", 23, 150));
        m.put("back", new Spec(158, "BACK", 4, 120));
        m.put("home", new Spec(172, "HOME", 3, 400));
        m.put("play_pause", new Spec(164, "MEDIA_PLAY_PAUSE", 85, 400));
        m.put("volume_up", new Spec(115, "VOLUME_UP", 24, 60));
        m.put("volume_down", new Spec(114, "VOLUME_DOWN", 25, 60));
        ALL = Collections.unmodifiableMap(m);
    }

    private Commands() {}
}
