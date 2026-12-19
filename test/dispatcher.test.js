import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDispatcher } from '../src/dispatcher.js';

function fakeTarget({ depth = 0, fail } = {}) {
  const sent = [];
  return {
    sent,
    queueDepth: depth,
    async send(command) {
      if (fail) throw fail;
      sent.push(command);
      return { latencyMs: 21, mode: 'evdev' };
    },
  };
}

function setup(opts = {}) {
  let t = 1000;
  const target = fakeTarget(opts);
  const d = createDispatcher({ target, now: () => t, ...opts.dispatcher });
  return { d, target, advance: (ms) => { t += ms; } };
}

test('sends allowlisted commands and reports latency', async () => {
  const { d, target } = setup();
  const r = await d.dispatch({ command: 'right', source: 'keyboard' });
  assert.deepEqual(r, { ok: true, status: 200, command: 'right', latencyMs: 21, mode: 'evdev' });
  assert.deepEqual(target.sent, ['right']);
  assert.equal(d.status().avgLatencyMs, 21);
});

test('rejects unknown and prototype-key commands without reaching the target', async () => {
  const { d, target } = setup();
  for (const command of ['reboot', '__proto__', 'constructor', 'shell', undefined, 42]) {
    const r = await d.dispatch({ command });
    assert.equal(r.status, 400);
    assert.equal(r.error, 'unknown_command');
  }
  assert.deepEqual(target.sent, []);
});

test('drops a replayed requestId', async () => {
  const { d, target, advance } = setup();
  const requestId = 'abcdef12-3456';
  assert.equal((await d.dispatch({ command: 'up', requestId })).ok, true);
  advance(1000);
  const r = await d.dispatch({ command: 'up', requestId });
  assert.equal(r.error, 'duplicate_request');
  assert.deepEqual(target.sent, ['up']);
  assert.equal((await d.dispatch({ command: 'up', requestId: 'x' })).error, 'bad_request_id');
});

test('suppresses the same command inside its repeat guard but allows quick distinct presses', async () => {
  const { d, target, advance } = setup();
  await d.dispatch({ command: 'play_pause' });
  advance(100);
  assert.equal((await d.dispatch({ command: 'play_pause' })).error, 'duplicate_suppressed');
  advance(400);
  assert.equal((await d.dispatch({ command: 'play_pause' })).ok, true);

  // Deliberate rapid navigation (e.g. Right x3 at ~8 presses/s) is allowed.
  for (let i = 0; i < 3; i++) {
    assert.equal((await d.dispatch({ command: 'right' })).ok, true);
    advance(120);
  }
  assert.deepEqual(target.sent, ['play_pause', 'play_pause', 'right', 'right', 'right']);
});

test('suppresses concurrent duplicates while the first is in flight', async () => {
  const { d, target } = setup();
  const [a, b] = await Promise.all([d.dispatch({ command: 'select' }), d.dispatch({ command: 'select' })]);
  assert.equal(a.ok, true);
  assert.equal(b.error, 'duplicate_suppressed');
  assert.deepEqual(target.sent, ['select']);
});

test('refuses to build a backlog when the TV is busy', async () => {
  const { d } = setup({ depth: 3 });
  assert.equal((await d.dispatch({ command: 'down' })).status, 503);
});

test('enforces a global rate cap', async () => {
  const { d, advance } = setup({ dispatcher: { maxPerSecond: 5 } });
  const names = ['up', 'down', 'left', 'right', 'back', 'select'];
  const results = [];
  for (const command of names) {
    results.push(await d.dispatch({ command }));
    advance(10);
  }
  assert.equal(results.filter((r) => r.ok).length, 5);
  assert.equal(results.at(-1).error, 'rate_limited');
});

test('reports TV unavailability as 503', async () => {
  const err = Object.assign(new Error('Fire TV is disconnected'), { code: 'TARGET_UNAVAILABLE' });
  const { d } = setup({ fail: err });
  const r = await d.dispatch({ command: 'home' });
  assert.equal(r.status, 503);
  assert.equal(r.error, 'tv_unavailable');
});
