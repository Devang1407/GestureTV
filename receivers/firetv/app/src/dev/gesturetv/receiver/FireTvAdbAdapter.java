package dev.gesturetv.receiver;

import java.util.HashMap;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Fire TV control through the TV's own adbd, using the same verified method as
 * the Mac bridge (src/targets/firetv): write key presses to the "amzkeyboard"
 * evdev node with the shell's print builtin (~20-40 ms), after checking that the
 * node's key layout maps every scancode as expected. Falls back to
 * `input keyevent` per command if that check fails.
 */
final class FireTvAdbAdapter implements TvAdapter {
    private static final String HOST = "127.0.0.1";
    private static final int PORT = 5555;
    private static final int AUTH_WAIT_MS = 60_000;
    private static final String[] PREFERRED_DEVICES = {"amzkeyboard", "Amazon Fire TV Remote"};

    private AdbClient adb;
    private Map<String, String> lines; // command -> shell line, built only from Commands
    private String model;
    private volatile String state = "starting";

    @Override
    public synchronized void ensureReady() throws Exception {
        if (adb == null) {
            try {
                adb = AdbClient.connect(HOST, PORT, AUTH_WAIT_MS);
            } catch (AdbClient.BusyException e) {
                state = "adb_busy";
                throw e;
            } catch (AdbClient.UnauthorizedException e) {
                state = "adb_unauthorized";
                throw e;
            } catch (Exception e) {
                state = "adb_unavailable";
                throw e;
            }
        }
        if (lines == null) discover();
        state = "connected";
    }

    @Override
    public synchronized long send(String command) throws Exception {
        if (!Commands.ALL.containsKey(command)) throw new IllegalArgumentException("unknown_command");
        ensureReady();
        long start = System.nanoTime();
        String out;
        try {
            out = adb.shell(lines.get(command) + "; echo __rc=$?");
        } catch (Exception e) {
            dropConnection();
            state = "adb_unavailable";
            throw e;
        }
        if (!out.contains("__rc=0")) throw new Exception("tv_rejected");
        return (System.nanoTime() - start) / 1_000_000;
    }

    @Override
    public String state() { return state; }

    @Override
    public String model() { return model; }

    @Override
    public synchronized void release() {
        dropConnection();
        if ("connected".equals(state)) state = "idle";
    }

    private void dropConnection() {
        if (adb != null) adb.close();
        adb = null;
    }

    private void discover() throws Exception {
        String[] props = adb.shell("getprop ro.product.model; getprop ro.product.cpu.abi").split("\n");
        model = props.length > 0 ? props[0].trim() : null;
        String abi = props.length > 1 ? props[1].trim() : "";

        Map<String, String> built = new HashMap<>();
        Evdev evdev = abi.contains("64") ? null : findEvdev();
        for (Map.Entry<String, Commands.Spec> e : Commands.ALL.entrySet()) {
            Commands.Spec spec = e.getValue();
            if (evdev != null && spec.layoutLabel.equals(evdev.layout.get(spec.scancode))) {
                built.put(e.getKey(), keyPressLine(evdev.path, spec.scancode));
            } else {
                built.put(e.getKey(), "input keyevent " + spec.keycode);
            }
        }
        lines = built;
    }

    private static final class Evdev {
        String path;
        Map<Integer, String> layout;
    }

    private Evdev findEvdev() throws Exception {
        Map<String, String> eventByName = new HashMap<>();
        for (String block : adb.shell("cat /proc/bus/input/devices").split("\\n\\s*\\n")) {
            Matcher name = Pattern.compile("^N: Name=\"([^\"]*)\"", Pattern.MULTILINE).matcher(block);
            Matcher handlers = Pattern.compile("^H: Handlers=.*\\b(event\\d+)\\b", Pattern.MULTILINE).matcher(block);
            if (name.find() && handlers.find()) eventByName.put(name.group(1), handlers.group(1));
        }
        Map<String, String> layoutByPath = new HashMap<>();
        String current = null;
        for (String line : adb.shell("dumpsys input | grep -E \"^ +(Path|KeyLayoutFile):\"").split("\n")) {
            Matcher p = Pattern.compile("^\\s*Path:\\s*(\\S+)").matcher(line);
            Matcher k = Pattern.compile("^\\s*KeyLayoutFile:\\s*(\\S*)").matcher(line);
            if (p.find()) current = p.group(1);
            else if (k.find() && current != null) {
                if (!k.group(1).isEmpty()) layoutByPath.put(current, k.group(1));
                current = null;
            }
        }
        for (String wanted : PREFERRED_DEVICES) {
            String event = eventByName.get(wanted);
            if (event == null) continue;
            String path = "/dev/input/" + event;
            String kl = layoutByPath.get(path);
            if (kl == null || !kl.matches("^/[\\w./-]+\\.kl$")) continue;
            if (!adb.shell("print -n '' > " + path + " && echo writable").contains("writable")) continue;
            Evdev ev = new Evdev();
            ev.path = path;
            ev.layout = new HashMap<>();
            for (String line : adb.shell("cat " + kl).split("\n")) {
                Matcher m = Pattern.compile("^\\s*key\\s+(\\d+)\\s+([A-Z0-9_]+)").matcher(line);
                if (m.find()) ev.layout.put(Integer.parseInt(m.group(1)), m.group(2));
            }
            return ev;
        }
        return null;
    }

    // struct input_event for 32-bit userspace: 8-byte timeval (zero), u16 type, u16 code, s32 value.
    private static String keyPressLine(String devicePath, int scancode) {
        if (!devicePath.matches("^/dev/input/event\\d{1,3}$")) throw new IllegalArgumentException(devicePath);
        StringBuilder sb = new StringBuilder("print -n '");
        appendEvent(sb, 1, scancode, 1);
        appendEvent(sb, 0, 0, 0);
        appendEvent(sb, 1, scancode, 0);
        appendEvent(sb, 0, 0, 0);
        return sb.append("' > ").append(devicePath).toString();
    }

    private static void appendEvent(StringBuilder sb, int type, int code, int value) {
        int[] bytes = new int[16];
        bytes[8] = type & 0xff;
        bytes[9] = (type >> 8) & 0xff;
        bytes[10] = code & 0xff;
        bytes[11] = (code >> 8) & 0xff;
        for (int i = 0; i < 4; i++) bytes[12 + i] = (value >> (8 * i)) & 0xff;
        for (int b : bytes) sb.append(String.format("\\x%02x", b));
    }
}
