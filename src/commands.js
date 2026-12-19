// The complete set of commands GestureTV will ever send to a TV.
//
// This allowlist is the only thing the HTTP API accepts. A request names a
// command; it never carries a key code, scancode, or shell text. Each target
// (Fire TV today, Roku later) maps these names to its own protocol.
//
//   scancode      Linux input scancode (raw evdev injection on Fire TV)
//   layoutLabel   label the Android key layout (.kl) must map the scancode to
//   androidKeycode  numeric KEYCODE_* used by the `input keyevent` fallback
//   repeatGuardMs   identical commands closer together than this are treated
//                   as accidental duplicates and dropped
const COMMANDS = {
  up:          { label: 'Up',          scancode: 103, layoutLabel: 'DPAD_UP',          androidKeycode: 19, repeatGuardMs: 60 },
  down:        { label: 'Down',        scancode: 108, layoutLabel: 'DPAD_DOWN',        androidKeycode: 20, repeatGuardMs: 60 },
  left:        { label: 'Left',        scancode: 105, layoutLabel: 'DPAD_LEFT',        androidKeycode: 21, repeatGuardMs: 60 },
  right:       { label: 'Right',       scancode: 106, layoutLabel: 'DPAD_RIGHT',       androidKeycode: 22, repeatGuardMs: 60 },
  select:      { label: 'Select',      scancode: 96,  layoutLabel: 'DPAD_CENTER',      androidKeycode: 23, repeatGuardMs: 150 },
  back:        { label: 'Back',        scancode: 158, layoutLabel: 'BACK',             androidKeycode: 4,  repeatGuardMs: 120 },
  home:        { label: 'Home',        scancode: 172, layoutLabel: 'HOME',             androidKeycode: 3,  repeatGuardMs: 400 },
  play_pause:  { label: 'Play/Pause',  scancode: 164, layoutLabel: 'MEDIA_PLAY_PAUSE', androidKeycode: 85, repeatGuardMs: 400 },
  volume_up:   { label: 'Volume Up',   scancode: 115, layoutLabel: 'VOLUME_UP',        androidKeycode: 24, repeatGuardMs: 60 },
  volume_down: { label: 'Volume Down', scancode: 114, layoutLabel: 'VOLUME_DOWN',      androidKeycode: 25, repeatGuardMs: 60 },
};

for (const def of Object.values(COMMANDS)) Object.freeze(def);
Object.freeze(COMMANDS);

export { COMMANDS };

export function isCommand(name) {
  return typeof name === 'string' && Object.hasOwn(COMMANDS, name);
}

export function publicCommandList() {
  return Object.entries(COMMANDS).map(([name, def]) => ({
    name,
    label: def.label,
    repeatGuardMs: def.repeatGuardMs,
  }));
}
