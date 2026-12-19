import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { createDispatcher } from '../src/dispatcher.js';
import { createHttpServer } from '../src/http-server.js';

const sent = [];
const target = {
  queueDepth: 0,
  async send(command) {
    sent.push(command);
    return { latencyMs: 20, mode: 'evdev' };
  },
  status: () => ({ type: 'firetv', state: 'connected', address: '192.168.1.50:5555', commandModes: {} }),
};

let app;
let port;

before(async () => {
  app = createHttpServer({
    port: 0,
    dispatcher: createDispatcher({ target }),
    target,
    publicDir: fileURLToPath(new URL('../public', import.meta.url)),
  });
  port = await app.listen();
});
after(() => app.close());

// Raw requests so Host/Origin headers can be set freely.
function request({ method = 'GET', path = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => {
        let json;
        try { json = JSON.parse(data); } catch {}
        resolve({ status: res.statusCode, headers: res.headers, body: data, json });
      });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}

const postCommand = (body, headers = {}) =>
  request({ method: 'POST', path: '/api/command', headers: { 'Content-Type': 'application/json', ...headers }, body });

test('binds to loopback only', () => {
  assert.equal(app.server.address().address, '127.0.0.1');
});

test('serves the remote page with a strict CSP', async () => {
  const r = await request();
  assert.equal(r.status, 200);
  assert.match(r.body, /GestureTV/);
  assert.match(r.headers['content-security-policy'], /default-src 'self'/);
  assert.equal((await request({ path: '/js/main.js' })).status, 200);
});

test('does not serve files outside the static allowlist', async () => {
  for (const p of ['/../.env', '/%2e%2e/.env', '/.env', '/src/server.js', '/package.json', '/js/../../.env']) {
    assert.equal((await request({ path: p })).status, 404, p);
  }
});

test('accepts an allowlisted command', async () => {
  const r = await postCommand({ command: 'right', requestId: 'req-00000001', source: 'test' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { ok: true, status: 200, command: 'right', latencyMs: 20, mode: 'evdev' });
  assert.equal(sent.at(-1), 'right');
});

test('rejects commands outside the allowlist', async () => {
  const before = sent.length;
  for (const command of ['reboot', 'shell input keyevent 3', '__proto__', 'constructor']) {
    const r = await postCommand({ command });
    assert.equal(r.status, 400, command);
    assert.equal(r.json.error, 'unknown_command');
  }
  assert.equal((await postCommand({ command: 'up', keycode: 26, shell: 'reboot' })).json.command, 'up');
  assert.equal(sent.length, before + 1);
});

test('requires JSON, bounded bodies and POST', async () => {
  assert.equal((await request({ method: 'POST', path: '/api/command', headers: { 'Content-Type': 'text/plain' }, body: '{"command":"up"}' })).status, 415);
  assert.equal((await request({ method: 'POST', path: '/api/command', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'command=up' })).status, 415);
  assert.equal((await postCommand('{not json')).status, 400);
  assert.equal((await postCommand({ command: 'up', pad: 'x'.repeat(2000) })).status, 413);
  assert.equal((await request({ path: '/api/command' })).status, 405);
});

test('blocks foreign Host headers (DNS rebinding) and cross-site origins', async () => {
  assert.equal((await request({ headers: { Host: `evil.example:${port}` } })).status, 403);
  assert.equal((await request({ path: '/api/status', headers: { Host: `192.168.0.10:${port}` } })).status, 403);
  assert.equal((await postCommand({ command: 'home' }, { Origin: 'http://evil.example' })).status, 403);
  assert.equal((await postCommand({ command: 'home' }, { Origin: 'null' })).status, 403);
  assert.equal((await postCommand({ command: 'home' }, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  // Another app on a different localhost port is "same-site" but not same-origin.
  assert.equal((await postCommand({ command: 'home' }, { 'Sec-Fetch-Site': 'same-site', Origin: 'http://localhost:8787' })).status, 403);
  assert.equal((await postCommand({ command: 'home' }, { 'Sec-Fetch-Site': 'same-site' })).status, 403);
  // Opening the page itself from a link elsewhere is allowed.
  assert.equal((await request({ headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 200);
  const ok = await postCommand({ command: 'home' }, { Origin: `http://localhost:${port}`, Host: `localhost:${port}` });
  assert.equal(ok.status, 200);
});

test('status reports target, dispatch stats and the public command list', async () => {
  const r = await request({ path: '/api/status' });
  assert.equal(r.status, 200);
  assert.equal(r.json.target.state, 'connected');
  assert.equal(r.json.commands.length, 10);
  assert.equal(typeof r.json.dispatch.sent, 'number');
  assert.equal(r.headers['cache-control'], 'no-store');
});
