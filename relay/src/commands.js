// Command names the relay will forward. Mirrors the bridge allowlist in
// ../../src/commands.js (a test keeps them identical). The relay only checks
// names; each receiver still enforces its own allowlist and duplicate rules.
export const COMMANDS = Object.freeze([
  'up', 'down', 'left', 'right', 'select',
  'back', 'home', 'play_pause', 'volume_up', 'volume_down',
]);

const SET = new Set(COMMANDS);
export const isCommand = name => typeof name === 'string' && SET.has(name);
