import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COMMANDS, isCommand, publicCommandList } from '../src/commands.js';
import { BIND_HOST, parseConfig } from '../src/config.js';

test('allowlist contains exactly the Phase 1 commands', () => {
  assert.deepEqual(Object.keys(COMMANDS).sort(), [
    'back', 'down', 'home', 'left', 'play_pause', 'right', 'select', 'up', 'volume_down', 'volume_up',
  ]);
  assert.ok(Object.isFrozen(COMMANDS));
  for (const def of Object.values(COMMANDS)) {
    assert.ok(Object.isFrozen(def));
    assert.ok(Number.isInteger(def.scancode) && Number.isInteger(def.androidKeycode));
  }
});

test('isCommand rejects anything outside the allowlist', () => {
  for (const bad of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'reboot', 'input keyevent 3', '', null, undefined, 3, {}, ['up']]) {
    assert.equal(isCommand(bad), false, String(bad));
  }
  assert.equal(isCommand('up'), true);
});

test('public command list does not leak scancodes or keycodes', () => {
  for (const c of publicCommandList()) assert.deepEqual(Object.keys(c).sort(), ['label', 'name', 'repeatGuardMs']);
});

test('server bind host is loopback', () => {
  assert.equal(BIND_HOST, '127.0.0.1');
});

test('config requires a valid FIRETV_ADDRESS', () => {
  assert.throws(() => parseConfig({}), /FIRETV_ADDRESS is required/);
  assert.throws(() => parseConfig({ FIRETV_ADDRESS: '192.168.1.50' }), /host:port/);
  assert.throws(() => parseConfig({ FIRETV_ADDRESS: '1.2.3.4:5555; rm -rf /' }), /host:port/);
  assert.throws(() => parseConfig({ FIRETV_ADDRESS: '1.2.3.4:5555', FIRETV_INJECT: 'shell' }), /FIRETV_INJECT/);
  assert.throws(() => parseConfig({ FIRETV_ADDRESS: '1.2.3.4:5555', PORT: '99999' }), /PORT/);
  const cfg = parseConfig({ FIRETV_ADDRESS: '192.168.1.50:5555' });
  assert.deepEqual(cfg, { tvAddress: '192.168.1.50:5555', port: 8790, injectMode: 'auto', adbPath: 'adb' });
  assert.equal(parseConfig({ FIRETV_ADDRESS: 'firetv.local:5555' }).tvAddress, 'firetv.local:5555');
});
