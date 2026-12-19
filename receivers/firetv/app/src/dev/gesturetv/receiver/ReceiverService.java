package dev.gesturetv.receiver;

import android.app.Notification;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.os.IBinder;
import android.util.Log;

import org.json.JSONObject;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import java.util.Scanner;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import javax.net.ssl.HttpsURLConnection;

/**
 * The standalone receiver: a foreground service that keeps one outbound
 * WebSocket to the GestureTV relay (as this home's receiver) and executes
 * allowlisted commands through a {@link TvAdapter}. Protocol: relay/PROTOCOL.md.
 *
 * Commands are executed one at a time, never queued beyond a small cap and
 * never retried (the TV may already have acted). The ADB connection is released
 * after a minute idle so a computer can still connect for setup and updates.
 */
public final class ReceiverService extends Service {
    private static final String TAG = "GestureTV";
    private static final long[] BACKOFF_MS = {1000, 2000, 5000, 10000, 30000};
    private static final int MAX_PENDING = 3;
    private static final long IDLE_RELEASE_MS = 60_000;

    // Read by MainActivity for the on-TV status screen.
    static volatile String relayStatus = "Starting";
    static volatile String tvStatus = "—";
    static volatile String lastCommand = "None yet";

    // Fire OS 6.7 adbd refuses connections from the TV itself, so the on-TV
    // receiver uses the built-in remote API (FireTvAdbAdapter stays for
    // builds where local ADB is allowed).
    private TvAdapter tv;
    private final ExecutorService tvThread = Executors.newSingleThreadExecutor();
    private final ScheduledExecutorService timers = Executors.newSingleThreadScheduledExecutor();
    private final AtomicInteger pending = new AtomicInteger();
    private final Map<String, Long> lastSentAt = new HashMap<>();
    private volatile boolean running;
    private volatile WebSocketClient ws;
    private Thread loop;
    private ScheduledFuture<?> idleRelease;
    private String lastStatusSent = "";

    static void start(Context context) {
        context.startService(new Intent(context, ReceiverService.class));
    }

    /** Starts the service, dropping any current relay connection (e.g. after a relay change). */
    static void reconnect(Context context) {
        context.startService(new Intent(context, ReceiverService.class).putExtra("reconnect", true));
    }

    @Override
    public void onCreate() {
        super.onCreate();
        System.setProperty("http.keepAlive", "false"); // see NativeRemoteApi
        tv = new FireTvApiAdapter(this);
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), 0);
        Notification n = new Notification.Builder(this)
                .setContentTitle("GestureTV receiver")
                .setContentText("Listening for glasses commands")
                .setSmallIcon(R.drawable.icon)
                .setContentIntent(open)
                .setOngoing(true)
                .build();
        startForeground(1, n);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (loop != null && intent != null && intent.getBooleanExtra("reconnect", false)) {
            WebSocketClient c = ws;
            if (c != null) c.close(); // the relay loop reconnects with the new settings
        }
        if (loop == null) {
            running = true;
            loop = new Thread(this::runLoop, "gesturetv-relay");
            loop.start();
            timers.scheduleAtFixedRate(this::ping, 25, 25, TimeUnit.SECONDS);
            // Keep the TV's remote service awake and report its health.
            timers.scheduleAtFixedRate(() -> tvThread.submit(() -> {
                if (tv instanceof FireTvApiAdapter) ((FireTvApiAdapter) tv).keepAlive();
                sendStatus();
            }), 20, 20, TimeUnit.SECONDS);
        }
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        running = false;
        WebSocketClient c = ws;
        if (c != null) c.close();
        timers.shutdownNow();
        tvThread.submit(tv::release);
        tvThread.shutdown();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    // ------------------------------------------------------------ relay loop
    private void runLoop() {
        Config config = new Config(this);
        int attempt = 0;
        while (running) {
            String relay = config.relayUrl();
            if (relay == null) {
                relayStatus = "Not set up (no relay URL)";
                sleep(5000);
                continue;
            }
            boolean gotReady = false;
            int closeCode = -1;
            try {
                if (config.homeId() == null) {
                    relayStatus = "Creating home on relay";
                    try {
                        createHome(config, relay);
                    } catch (RelayHttpException e) {
                        // Retrying cannot help and would use up the relay's per-IP
                        // limit: wait for new setup values, or for the limit to pass.
                        if (e.status == 401 || e.status == 403) {
                            relayStatus = (e.status == 401 ? "Setup token rejected" : "Relay refused setup") + "; run setup again";
                            waitForProvisioning(config, Long.MAX_VALUE);
                        } else if (e.status == 429) {
                            relayStatus = "Relay rate limit; retrying in 10 min";
                            waitForProvisioning(config, 10 * 60_000L);
                        } else {
                            throw e;
                        }
                        continue;
                    }
                }
                relayStatus = "Connecting";
                String url = relay.replaceFirst("^https", "wss").replaceAll("/$", "")
                        + "/v1/homes/" + config.homeId() + "/mac";
                WebSocketClient c = WebSocketClient.connect(URI.create(url));
                ws = c;
                lastStatusSent = "";
                c.sendText(new JSONObject().put("type", "auth").put("token", config.homeSecret()).toString());
                String text;
                while (running && (text = c.readText()) != null) {
                    if ("pong".equals(text)) continue;
                    JSONObject msg = new JSONObject(text);
                    String type = msg.optString("type");
                    if ("ready".equals(type)) {
                        gotReady = true;
                        attempt = 0;
                        relayStatus = "Connected to relay";
                        tvThread.submit(this::warmUp);
                    } else if ("cmd".equals(type)) {
                        onCommand(msg.optString("id"), msg.optString("from"), msg.optString("command"));
                    }
                }
            } catch (Exception e) {
                Log.w(TAG, "relay connection: " + e);
            } finally {
                WebSocketClient c = ws;
                ws = null;
                if (c != null) {
                    closeCode = c.closeCode();
                    c.close();
                }
            }
            if (!running) break;
            if (!gotReady && closeCode == 4401) {
                // The relay explicitly rejected this home's secret (e.g. relay reset).
                Log.w(TAG, "relay rejected home credentials; a new home will be created");
                config.setHome(null, null);
            }
            long delay = BACKOFF_MS[Math.min(attempt++, BACKOFF_MS.length - 1)];
            relayStatus = "Reconnecting in " + delay / 1000 + " s";
            sleep(delay);
        }
    }

    /** Sleeps until the relay URL or setup token changes, or maxMs passes. */
    private void waitForProvisioning(Config config, long maxMs) {
        String before = config.relayUrl() + "|" + config.setupToken();
        long end = maxMs == Long.MAX_VALUE ? Long.MAX_VALUE : System.currentTimeMillis() + maxMs;
        while (running && System.currentTimeMillis() < end
                && before.equals(config.relayUrl() + "|" + config.setupToken())) {
            sleep(5000);
        }
    }

    static final class RelayHttpException extends IOException {
        final int status;

        RelayHttpException(int status, String message) {
            super(message);
            this.status = status;
        }
    }

    private void createHome(Config config, String relay) throws Exception {
        if (config.setupToken() == null) throw new IOException("setup token missing (run setup again)");
        JSONObject r = request("POST", relay.replaceAll("/$", "") + "/v1/homes", config.setupToken(), 201);
        config.setHome(r.getString("homeId"), r.getString("homeSecret"));
    }

    /** Relay admin call for this TV's home (Bearer home secret). */
    static JSONObject homeRequest(Context context, String method, String suffix) throws Exception {
        Config config = new Config(context);
        if (config.relayUrl() == null || config.homeId() == null) throw new IOException("not set up yet");
        return request(method, config.relayUrl().replaceAll("/$", "") + "/v1/homes/" + config.homeId() + suffix, config.homeSecret(), 200);
    }

    /** Requests a fresh 8-digit pairing code (shown on the TV by MainActivity). */
    static JSONObject requestPairingCode(Context context) throws Exception {
        return homeRequest(context, "POST", "/pairing-codes");
    }

    static JSONObject request(String method, String url, String bearer, int expected) throws Exception {
        HttpsURLConnection c = (HttpsURLConnection) new URL(url).openConnection();
        c.setRequestMethod(method);
        c.setConnectTimeout(8000);
        c.setReadTimeout(8000);
        c.setRequestProperty("Content-Type", "application/json");
        if (bearer != null) c.setRequestProperty("Authorization", "Bearer " + bearer);
        if ("POST".equals(method)) {
            c.setDoOutput(true);
            try (OutputStream o = c.getOutputStream()) {
                o.write("{}".getBytes(StandardCharsets.UTF_8));
            }
        }
        int code = c.getResponseCode();
        if (code != expected) {
            c.disconnect();
            throw new RelayHttpException(code, code == 401 ? "relay HTTP 401 (unauthorized)" : code == 403 ? "relay HTTP 403 (setup disabled or forbidden)" : "relay HTTP " + code);
        }
        try (InputStream in = c.getInputStream(); Scanner s = new Scanner(in, "UTF-8").useDelimiter("\\A")) {
            return new JSONObject(s.hasNext() ? s.next() : "{}");
        } finally {
            c.disconnect();
        }
    }

    // ------------------------------------------------------------ commands
    private void onCommand(String id, String from, String command) {
        Commands.Spec spec = Commands.ALL.get(command);
        if (spec == null) {
            reply(id, from, false, 0, "unknown_command");
            return;
        }
        long now = System.nanoTime() / 1_000_000;
        synchronized (lastSentAt) {
            Long last = lastSentAt.get(command);
            if (last != null && now - last < spec.repeatGuardMs) {
                reply(id, from, false, 0, "duplicate_suppressed");
                return;
            }
            lastSentAt.put(command, now);
        }
        if (pending.incrementAndGet() > MAX_PENDING) {
            pending.decrementAndGet();
            reply(id, from, false, 0, "busy");
            return;
        }
        tvThread.submit(() -> {
            try {
                long ms = tv.send(command);
                reply(id, from, true, ms, null);
                lastCommand = command + " · " + ms + " ms";
            } catch (Exception e) {
                String error = errorCode(e);
                reply(id, from, false, 0, error);
                lastCommand = command + " failed · " + error;
            } finally {
                pending.decrementAndGet();
                scheduleIdleRelease();
                sendStatus();
            }
        });
    }

    private static String errorCode(Exception e) {
        if (e instanceof AdbClient.BusyException) return "adb_busy";
        if (e instanceof AdbClient.UnauthorizedException) return "adb_unauthorized";
        String m = e.getMessage();
        if (m != null && m.matches("api_[a-z_]+")) return m;
        return "tv_unavailable";
    }

    private void reply(String id, String from, boolean ok, long latencyMs, String error) {
        try {
            JSONObject r = new JSONObject().put("type", "res").put("id", id).put("from", from).put("ok", ok);
            if (ok) r.put("latencyMs", latencyMs);
            else r.put("error", error);
            WebSocketClient c = ws;
            if (c != null) c.sendText(r.toString());
        } catch (Exception e) {
            Log.w(TAG, "reply failed: " + e);
        }
    }

    // Connect to adbd early so the one-time "Allow USB debugging?" prompt shows
    // as soon as the receiver starts, not on the first gesture.
    private void warmUp() {
        try {
            tv.ensureReady();
        } catch (Exception e) {
            Log.w(TAG, "tv not ready: " + e);
        }
        scheduleIdleRelease();
        sendStatus();
    }

    private synchronized void scheduleIdleRelease() {
        if (idleRelease != null) idleRelease.cancel(false);
        idleRelease = timers.schedule(() -> tvThread.submit(() -> {
            tv.release();
            sendStatus();
        }), IDLE_RELEASE_MS, TimeUnit.MILLISECONDS);
    }

    private void sendStatus() {
        String state = tv.state();
        tvStatus = state + (tv.model() != null ? " · " + tv.model() : "");
        try {
            JSONObject s = new JSONObject().put("type", "status")
                    .put("tv", new JSONObject().put("state", state).put("model", tv.model() == null ? JSONObject.NULL : tv.model()));
            String text = s.toString();
            WebSocketClient c = ws;
            if (c != null && !text.equals(lastStatusSent)) {
                c.sendText(text);
                lastStatusSent = text;
            }
        } catch (Exception e) {
            Log.w(TAG, "status failed: " + e);
        }
    }

    private void ping() {
        WebSocketClient c = ws;
        if (c == null) return;
        try {
            c.sendText("ping");
        } catch (IOException e) {
            c.close(); // the relay loop notices and reconnects
        }
    }

    private static void sleep(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException ignored) {
        }
    }
}
