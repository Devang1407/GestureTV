#!/usr/bin/env node
// Stand-in for `adb` used by the tests. Answers the probe commands with
// fixtures captured from a real Fire TV and records injected key presses
// (decoded scancodes) to $FAKE_ADB_LOG.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name) => fs.readFileSync(path.join(dir, name), 'utf8');
const args = process.argv.slice(2);
const logFile = process.env.FAKE_ADB_LOG;
const record = (entry) => logFile && fs.appendFileSync(logFile, JSON.stringify(entry) + '\n');

if (args[0] === 'connect') {
  console.log(`already connected to ${args[1]}`);
  process.exit(0);
}

const responses = [
  [/^getprop ro\.product\.model;/, () => 'AFTJMST12\nFire OS 6.7.0.8 (NS6708/5570)\n' + (process.env.FAKE_ABI || 'armeabi-v7a') + '\n'],
  [/^cat \/proc\/bus\/input\/devices$/, () => fixture('proc-input-devices.txt')],
  [/^dumpsys input/, () => fixture('dumpsys-input-layouts.txt')],
  [/^cat \/system\/usr\/keylayout\/.*\.kl$/, () => fixture('Generic.kl')],
  [/^print -n '' > \/dev\/input\/event\d+ && echo writable$/, () => 'writable\n'],
];

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (raw) => {
  const m = raw.match(/^\{ (.*); \} 2>&1; echo "(__GTV_\d+__)\$\?"$/);
  if (!m) return;
  const [, line, marker] = m;
  let out = '';
  let code = 0;
  const key = line.match(/^print -n '((?:\\x[0-9a-f]{2})+)' > (\/dev\/input\/event\d+)$/);
  const input = line.match(/^input keyevent (\d+)$/);
  if (line === 'true') {
    // probe
  } else if (key) {
    const bytes = Buffer.from(key[1].split('\\x').slice(1).map((h) => parseInt(h, 16)));
    const size = bytes.length / 4;
    record({ mode: 'evdev', device: key[2], scancode: bytes.readUInt16LE(size - 6), bytes: bytes.length });
  } else if (input) {
    record({ mode: 'input', keycode: Number(input[1]) });
  } else {
    const hit = responses.find(([re]) => re.test(line));
    if (hit) out = hit[1]();
    else { out = `fake-adb: unexpected command: ${line}\n`; code = 127; }
  }
  process.stdout.write(`${out}${marker}${code}\n`);
});
