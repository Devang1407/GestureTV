import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  encodeKeyPress,
  eventSize,
  keyPressShellLine,
  parseInputDevices,
  parseKeyLayout,
  parseKeyLayoutFiles,
} from '../src/targets/firetv/evdev.js';
import { COMMANDS } from '../src/commands.js';

const fixture = (name) => fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

test('encodes a 32-bit key press as down, sync, up, sync', () => {
  const buf = encodeKeyPress(115, eventSize(false));
  assert.equal(buf.length, 64);
  const ev = (i) => [buf.readUInt16LE(i * 16 + 8), buf.readUInt16LE(i * 16 + 10), buf.readInt32LE(i * 16 + 12)];
  assert.deepEqual([ev(0), ev(1), ev(2), ev(3)], [[1, 115, 1], [0, 0, 0], [1, 115, 0], [0, 0, 0]]);
  // timestamps are left zero
  assert.equal(buf.readUInt32LE(0) + buf.readUInt32LE(4), 0);
});

test('encodes the 64-bit layout with 24-byte events', () => {
  const buf = encodeKeyPress(103, eventSize(true));
  assert.equal(buf.length, 96);
  assert.deepEqual([buf.readUInt16LE(16), buf.readUInt16LE(18), buf.readInt32LE(20)], [1, 103, 1]);
});

test('shell line contains only hex escapes and a validated device path', () => {
  const line = keyPressShellLine('/dev/input/event6', 96, 16);
  assert.match(line, /^print -n '(\\x[0-9a-f]{2}){64}' > \/dev\/input\/event6$/);
  assert.throws(() => keyPressShellLine('/dev/input/event6; reboot', 96, 16));
  assert.throws(() => keyPressShellLine('/data/x', 96, 16));
  assert.throws(() => encodeKeyPress(-1, 16), RangeError);
  assert.throws(() => encodeKeyPress('96', 16), RangeError);
});

test('parses /proc/bus/input/devices from the real TV', () => {
  const devices = parseInputDevices(fixture('proc-input-devices.txt'));
  assert.deepEqual(devices.find((d) => d.name === 'amzkeyboard'), { name: 'amzkeyboard', event: 'event6' });
  assert.deepEqual(devices.find((d) => d.name === 'Amazon Fire TV Remote'), { name: 'Amazon Fire TV Remote', event: 'event5' });
  assert.equal(devices.find((d) => d.name === 'kcmouse').event, 'event4');
});

test('parses device key layout files from dumpsys input', () => {
  const map = parseKeyLayoutFiles(fixture('dumpsys-input-layouts.txt'));
  assert.equal(map.get('/dev/input/event6'), '/system/usr/keylayout/Generic.kl');
  assert.equal(map.get('/dev/input/event5'), '/system/usr/keylayout/Vendor_0171_Product_0412.kl');
  assert.equal(map.has('/dev/input/event3'), false);
});

test('every allowlisted command maps as expected in the TV key layout', () => {
  const layout = parseKeyLayout(fixture('Generic.kl'));
  for (const [name, def] of Object.entries(COMMANDS)) {
    assert.equal(layout.get(def.scancode), def.layoutLabel, name);
  }
});
