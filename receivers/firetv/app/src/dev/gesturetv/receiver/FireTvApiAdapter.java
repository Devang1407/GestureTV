package dev.gesturetv.receiver;

import android.accessibilityservice.AccessibilityService;
import android.content.Context;
import android.media.AudioManager;
import android.os.SystemClock;
import android.view.KeyEvent;

import java.io.IOException;
import java.net.ConnectException;
import java.util.HashMap;
import java.util.Map;

/**
 * Fire TV control without ADB, for Fire OS builds whose adbd refuses
 * connections from the TV itself:
 *
 * - D-pad, Select, Back, Home: the TV's built-in remote API on 127.0.0.1:8080,
 *   kept alive with periodic status requests and woken over DIAL when it hangs.
 * - Volume and Play/Pause: Android's AudioManager (official, no permission).
 * - Back and Home fall back to the optional accessibility service when the
 *   remote API does not answer.
 *
 * A command is never retried once it may have reached the TV; only a refused
 * connection (nothing was sent) is retried once after a wake.
 */
final class FireTvApiAdapter implements TvAdapter {
    private static final Map<String, String> API_PATHS = new HashMap<>();

    static {
        API_PATHS.put("up", "/v1/FireTV?action=dpad_up");
        API_PATHS.put("down", "/v1/FireTV?action=dpad_down");
        API_PATHS.put("left", "/v1/FireTV?action=dpad_left");
        API_PATHS.put("right", "/v1/FireTV?action=dpad_right");
        API_PATHS.put("select", "/v1/FireTV?action=select");
        API_PATHS.put("back", "/v1/FireTV?action=back");
        API_PATHS.put("home", "/v1/FireTV?action=home");
    }

    private final Context context;
    private final Config config;
    private volatile String state = "starting";
    private final String model = android.os.Build.MODEL;

    FireTvApiAdapter(Context context) {
        this.context = context.getApplicationContext();
        this.config = new Config(context);
    }

    private NativeRemoteApi api() {
        return new NativeRemoteApi(config.apiToken(), config.apiCertSha256());
    }

    @Override
    public void ensureReady() throws Exception {
        if (config.apiToken() == null) {
            state = "api_unpaired";
            throw new IOException("api_unpaired");
        }
        keepAlive();
        if (!"connected".equals(state)) throw new IOException(state);
    }

    /** Called every ~20 s by the service, and before use. Wakes the API if it does not answer. */
    void keepAlive() {
        if (config.apiToken() == null) {
            state = "api_unpaired";
            return;
        }
        if (ping()) {
            state = "connected";
            return;
        }
        NativeRemoteApi.wake();
        SystemClock.sleep(1500);
        state = ping() ? "connected" : "api_unresponsive";
    }

    private boolean ping() {
        try {
            return api().status().status == 200;
        } catch (IOException e) {
            return false;
        }
    }

    @Override
    public long send(String command) throws Exception {
        if (!Commands.ALL.containsKey(command)) throw new IllegalArgumentException("unknown_command");
        long start = SystemClock.elapsedRealtime();
        switch (command) {
            case "volume_up":
                audio().adjustStreamVolume(AudioManager.STREAM_MUSIC, AudioManager.ADJUST_RAISE, AudioManager.FLAG_SHOW_UI);
                return SystemClock.elapsedRealtime() - start;
            case "volume_down":
                audio().adjustStreamVolume(AudioManager.STREAM_MUSIC, AudioManager.ADJUST_LOWER, AudioManager.FLAG_SHOW_UI);
                return SystemClock.elapsedRealtime() - start;
            case "play_pause":
                long t = SystemClock.uptimeMillis();
                audio().dispatchMediaKeyEvent(new KeyEvent(t, t, KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, 0));
                audio().dispatchMediaKeyEvent(new KeyEvent(t, t, KeyEvent.ACTION_UP, KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, 0));
                return SystemClock.elapsedRealtime() - start;
            default:
                break;
        }

        if (config.apiToken() != null) {
            try {
                NativeRemoteApi.Result r = callApi(API_PATHS.get(command));
                if (r.status == 200) {
                    state = "connected";
                    return SystemClock.elapsedRealtime() - start;
                }
                if (r.status == 403) state = "api_unpaired";
            } catch (IOException e) {
                state = "api_unresponsive";
                new Thread(NativeRemoteApi::wake).start();
            }
        }
        // Fallback for Back/Home when the remote API is unavailable.
        AccessibilityService a = GestureAccessibilityService.instance;
        if (a != null && ("back".equals(command) || "home".equals(command))) {
            boolean ok = a.performGlobalAction("back".equals(command)
                    ? AccessibilityService.GLOBAL_ACTION_BACK : AccessibilityService.GLOBAL_ACTION_HOME);
            if (ok) return SystemClock.elapsedRealtime() - start;
        }
        throw new IOException(state);
    }

    // Retry only when the connection was refused, i.e. nothing reached the TV.
    private NativeRemoteApi.Result callApi(String path) throws IOException {
        try {
            return api().action(path);
        } catch (ConnectException refused) {
            NativeRemoteApi.wake();
            SystemClock.sleep(1000);
            return api().action(path);
        }
    }

    private AudioManager audio() {
        return (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
    }

    @Override
    public String state() { return state; }

    @Override
    public String model() { return model; }

    @Override
    public void release() {
        // Nothing held: every API call uses its own connection.
    }
}
