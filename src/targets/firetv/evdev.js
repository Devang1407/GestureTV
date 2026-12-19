// Helpers for injecting key presses straight into a Linux evdev node on the TV.
//
// Why: `adb shell input keyevent` starts a Java process on every call, which
// costs ~1.4 s per key on Fire OS 6. Writing a `struct input_event` sequence
// to /dev/input/eventN from the already-open shell takes ~20-40 ms.

const EV_SYN = 0;
const EV_KEY = 1;
const SYN_REPORT = 0;

// struct input_event { struct timeval time; __u16 type; __u16 code; __s32 value; }
// timeval is 2x4 bytes for 32-bit userspace (armeabi-v7a, verified on Fire OS 6)
// and 2x8 bytes for 64-bit userspace (untested). The kernel ignores the
// timestamp on write, so it stays zero.
export function eventSize(is64BitUserspace) {
  return is64BitUserspace ? 24 : 16;
}

function encodeEvent(type, code, value, size) {
  const buf = Buffer.alloc(size);
  const off = size - 8;
  buf.writeUInt16LE(type, off);
  buf.writeUInt16LE(code, off + 2);
  buf.writeInt32LE(value, off + 4);
  return buf;
}

// Full key press: down, sync, up, sync.
export function encodeKeyPress(scancode, size) {
  if (!Number.isInteger(scancode) || scancode < 1 || scancode > 0x2ff) {
    throw new RangeError(`invalid scancode ${scancode}`);
  }
  return Buffer.concat([
    encodeEvent(EV_KEY, scancode, 1, size),
    encodeEvent(EV_SYN, SYN_REPORT, 0, size),
    encodeEvent(EV_KEY, scancode, 0, size),
    encodeEvent(EV_SYN, SYN_REPORT, 0, size),
  ]);
}

// A shell line that writes the bytes using the mksh `print` builtin, so no
// extra process is spawned on the TV. Only \xHH escapes are emitted.
export function keyPressShellLine(devicePath, scancode, size) {
  if (!/^\/dev\/input\/event\d{1,3}$/.test(devicePath)) {
    throw new Error(`refusing unexpected device path ${devicePath}`);
  }
  const escaped = [...encodeKeyPress(scancode, size)]
    .map((b) => '\\x' + b.toString(16).padStart(2, '0'))
    .join('');
  return `print -n '${escaped}' > ${devicePath}`;
}

// Parse /proc/bus/input/devices into [{ name, event: 'eventN' }].
export function parseInputDevices(text) {
  const devices = [];
  for (const block of text.split(/\n\s*\n/)) {
    const name = block.match(/^N: Name="([^"]*)"/m)?.[1];
    const handlers = block.match(/^H: Handlers=(.*)$/m)?.[1];
    const event = handlers?.match(/\bevent\d+\b/)?.[0];
    if (name !== undefined && event) devices.push({ name, event });
  }
  return devices;
}

// Parse `dumpsys input` lines into a map of device path -> key layout file.
export function parseKeyLayoutFiles(text) {
  const map = new Map();
  let currentPath = null;
  for (const line of text.split('\n')) {
    const p = line.match(/^\s*Path:\s*(\S+)/);
    if (p) { currentPath = p[1]; continue; }
    const k = line.match(/^\s*KeyLayoutFile:\s*(\S*)/);
    if (k && currentPath) {
      if (k[1]) map.set(currentPath, k[1]);
      currentPath = null;
    }
  }
  return map;
}

// Parse an Android .kl file into a map of scancode -> key label.
export function parseKeyLayout(text) {
  const map = new Map();
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*key\s+(\d+)\s+([A-Z0-9_]+)/);
    if (m) map.set(Number(m[1]), m[2]);
  }
  return map;
}
