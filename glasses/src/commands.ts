// TV command vocabulary. Mirrors the Phase 1 bridge allowlist in
// ../../src/commands.js (names and repeat guards) so the glasses app can later
// talk to the bridge without translation. A parity test keeps them in sync.
export const COMMANDS = {
  up: {label: 'Up', repeatGuardMs: 60},
  down: {label: 'Down', repeatGuardMs: 60},
  left: {label: 'Left', repeatGuardMs: 60},
  right: {label: 'Right', repeatGuardMs: 60},
  select: {label: 'Select', repeatGuardMs: 150},
  back: {label: 'TV Back', repeatGuardMs: 120},
  home: {label: 'TV Home', repeatGuardMs: 400},
  play_pause: {label: 'Play/Pause', repeatGuardMs: 400},
  volume_up: {label: 'Volume up', repeatGuardMs: 60},
  volume_down: {label: 'Volume down', repeatGuardMs: 60},
} as const;

export type CommandName = keyof typeof COMMANDS;

// Direct Navigation mode only. Standard DOM key values that the glasses
// deliver for Neural Band / touchpad input (Meta docs: "Input and navigation").
export const DIRECT_KEYS: Readonly<Record<string, CommandName>> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  Enter: 'select',
};
