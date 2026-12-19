import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { COMMANDS } from '../src/commands.js';
import { FireTvTarget } from '../src/targets/firetv/firetv-target.js';
import { ShellSession } from '../src/targets/firetv/shell-session.js';

const FAKE_ADB = fileURLToPath(new URL('./fixtures/fake-adb.js', import.meta.url));

async function withTarget(opts, fn) {
  const logFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gesturetv-')), 'adb.log');
  process.env.FAKE_ADB_LOG = logFile;
  if (opts.abi) process.env.FAKE_ABI = opts.abi;
  const target = new FireTvTarget({ tvAddress: '192.168.1.50:5555', adbPath: FAKE_ADB, commands: COMMANDS, ...opts });
  try {
    target.start();
    while (target.status().state !== 'connected') {
      const [state] = await once(target, 'state');
      if (state === 'disconnected') throw new Error(target.status().error);
    }
    const injected = () => (fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
    await fn(target, injected);
  } finally {
    target.stop();
    delete process.env.FAKE_ADB_LOG;
    delete process.env.FAKE_ABI;
  }
}

test('ShellSession runs lines in FIFO order and attributes output correctly', async () => {
  const s = new ShellSession({ command: '/bin/sh' });
  const results = await Promise.all([
    s.run('echo one'),
    s.run('sleep 0.05; echo two'),
    s.run('echo three; false'),
    s.run('echo oops >&2'),
  ]);
  assert.deepEqual(results.map((r) => [r.output.trim(), r.exitCode]), [['one', 0], ['two', 0], ['three', 1], ['oops', 0]]);
  assert.ok(results.every((r) => typeof r.ms === 'number'));
  s.close();
});

test('ShellSession rejects pending work when the shell dies', async () => {
  const s = new ShellSession({ command: '/bin/sh' });
  const pending = s.run('exit 3');
  const queued = s.run('echo never');
  await assert.rejects(pending, /ADB shell closed/);
  await assert.rejects(queued, /ADB shell closed/);
  await assert.rejects(s.run('echo after'), /not running/);
});

test('ShellSession times out and closes a wedged shell', async () => {
  const s = new ShellSession({ command: '/bin/sh', timeoutMs: 100 });
  await assert.rejects(s.run('sleep 5'), /timed out/);
  assert.equal(s.closed, true);
});

test('Fire TV target discovers amzkeyboard and injects verified scancodes via evdev', async () => {
  await withTarget({}, async (target, injected) => {
    const st = target.status();
    assert.equal(st.model, 'AFTJMST12');
    assert.equal(st.inputDevice, '/dev/input/event6 (amzkeyboard)');
    assert.equal(st.eventSize, 16);
    assert.ok(Object.values(st.commandModes).every((m) => m === 'evdev'));

    for (const name of Object.keys(COMMANDS)) {
      const r = await target.send(name);
      assert.equal(r.mode, 'evdev');
    }
    assert.deepEqual(
      injected().map((e) => [e.device, e.scancode, e.bytes]),
      Object.values(COMMANDS).map((d) => ['/dev/input/event6', d.scancode, 64]),
    );
  });
});

test('FIRETV_INJECT=input uses numeric `input keyevent` only', async () => {
  await withTarget({ injectMode: 'input' }, async (target, injected) => {
    await target.send('home');
    await target.send('volume_up');
    assert.deepEqual(injected(), [{ mode: 'input', keycode: 3 }, { mode: 'input', keycode: 24 }]);
  });
});

test('64-bit userspace falls back to `input keyevent` in auto mode', async () => {
  await withTarget({ abi: 'arm64-v8a' }, async (target) => {
    assert.ok(Object.values(target.status().commandModes).every((m) => m === 'input'));
  });
});

test('unknown command names are never sent', async () => {
  await withTarget({}, async (target, injected) => {
    await assert.rejects(target.send('__proto__'), /unavailable/);
    await assert.rejects(target.send('reboot'), /unavailable/);
    assert.deepEqual(injected(), []);
  });
});
