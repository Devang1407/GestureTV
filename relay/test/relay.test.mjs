// Integration test against a deployed (or `wrangler dev`) relay.
//   RELAY_URL=https://gesturetv.<subdomain>.workers.dev RELAY_SETUP_TOKEN=<token> npm test
// Creates a throwaway home; sends no TV commands anywhere (the "mac" here is a
// test client, not the bridge).
import assert from 'node:assert/strict';

const RELAY = (process.env.RELAY_URL ?? '').replace(/\/$/, '');
const SETUP = process.env.RELAY_SETUP_TOKEN ?? '';
// The app served by the Worker is same-origin, so that is the default browser origin.
const ORIGIN = process.env.ALLOWED_ORIGIN ?? new URL(process.env.RELAY_URL ?? 'https://invalid.example').origin;
if (!RELAY.startsWith('https://') && !RELAY.startsWith('http://')) {
  console.error('Set RELAY_URL');
  process.exit(2);
}
const WSS = RELAY.replace(/^http/, 'ws');
const results = [];
async function step(name, fn) {
  try { await fn(); results.push(['PASS', name]); } catch (e) { results.push(['FAIL', name, e.message.split('\n')[0]]); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Minimal promise wrapper around Node's global WebSocket.
function open(path, {origin} = {}) {
  return new Promise(resolve => {
    const ws = new WebSocket(`${WSS}${path}`, origin ? {headers: {Origin: origin}} : undefined);
    const inbox = [];
    let waiter = null;
    const c = {ws, inbox, closed: null, opened: false};
    ws.onmessage = e => { inbox.push(e.data === 'pong' ? 'pong' : JSON.parse(e.data)); waiter?.(); };
    ws.onopen = () => { c.opened = true; resolve(c); };
    ws.onclose = e => { c.closed = e.code; waiter?.(); resolve(c); };
    // Node 22's WebSocket fires only 'error' (no 'close') when the handshake is refused.
    ws.onerror = () => { if (!c.opened) { c.closed = c.closed ?? 'refused'; resolve(c); } };
    c.next = async (pred = () => true, ms = 4000) => {
      const end = Date.now() + ms;
      for (;;) {
        const i = inbox.findIndex(pred);
        if (i !== -1) return inbox.splice(i, 1)[0];
        if (c.closed !== null || Date.now() > end) return null;
        await new Promise(r => { waiter = r; setTimeout(r, 50); });
      }
    };
    c.send = obj => ws.send(typeof obj === 'string' ? obj : JSON.stringify(obj));
    c.waitClose = async (ms = 4000) => { const end = Date.now() + ms; while (c.closed === null && Date.now() < end) await sleep(50); return c.closed; };
  });
}
const post = (path, body, headers = {}) =>
  fetch(`${RELAY}${path}`, {method: 'POST', headers: {'Content-Type': 'application/json', ...headers}, body: JSON.stringify(body ?? {})});

let homeId, homeSecret, code, deviceToken, mac, device;

await step('service answers at /v1/, and the app is served at /', async () => {
  assert.equal((await (await fetch(`${RELAY}/v1/`)).json()).service, 'gesturetv-relay');
  const app = await fetch(`${RELAY}/`);
  assert.match(await app.text(), /<title>GestureTV<\/title>/);
  const route = await fetch(`${RELAY}/direct`, {headers: {'Sec-Fetch-Mode': 'navigate', Accept: 'text/html'}});
  assert.match(await route.text(), /<title>GestureTV<\/title>/, 'app routes fall back to index.html');
  assert.equal((await fetch(`${RELAY}/v1/nope`)).status, 404, '/v1 paths always reach the relay');
});

await step('home creation needs the setup token; browsers can never create homes', async () => {
  assert.equal((await post('/v1/homes', {}, {Origin: ORIGIN, Authorization: `Bearer ${SETUP}`})).status, 403);
  assert.equal((await post('/v1/homes')).status, 401);
  assert.equal((await post('/v1/homes', {}, {Authorization: `Bearer ${'x'.repeat(43)}`})).status, 401);
  const r = await post('/v1/homes', {}, {Authorization: `Bearer ${SETUP}`});
  assert.equal(r.status, 201);
  ({homeId, homeSecret} = await r.json());
  assert.match(homeId, /^[A-Za-z0-9_-]{22}$/);
});

await step('receiver socket: wrong secret closed 4401, Origin refused, right secret ready', async () => {
  const bad = await open(`/v1/homes/${homeId}/mac`);
  bad.send({type: 'auth', token: 'x'.repeat(43)});
  assert.equal(await bad.waitClose(), 4401);
  const withOrigin = await open(`/v1/homes/${homeId}/mac`, {origin: ORIGIN});
  assert.equal(withOrigin.opened, false);
  mac = await open(`/v1/homes/${homeId}/mac`);
  mac.send({type: 'auth', token: homeSecret});
  assert.equal((await mac.next(m => m.type === 'ready'))?.role, 'mac');
});

await step('pairing codes need the home secret', async () => {
  assert.equal((await post(`/v1/homes/${homeId}/pairing-codes`, {}, {Authorization: `Bearer ${'x'.repeat(43)}`})).status, 401);
  assert.equal((await post(`/v1/homes/${homeId}/pairing-codes`, {}, {Authorization: `Bearer ${homeSecret}`, Origin: ORIGIN})).status, 403);
  const r = await post(`/v1/homes/${homeId}/pairing-codes`, {}, {Authorization: `Bearer ${homeSecret}`});
  assert.equal(r.status, 200);
  ({code} = await r.json());
  assert.match(code, /^\d{8}$/);
});

await step('pairing: wrong origin 403, wrong code 404, right code once, reuse 404', async () => {
  assert.equal((await post('/v1/pair', {code}, {Origin: 'https://evil.example'})).status, 403);
  assert.equal((await post('/v1/pair', {code})).status, 403);
  const wrong = String((Number(code) + 1) % 1e8).padStart(8, '0');
  assert.equal((await post('/v1/pair', {code: wrong}, {Origin: ORIGIN})).status, 404);
  const r = await post('/v1/pair', {code}, {Origin: ORIGIN});
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('access-control-allow-origin'), ORIGIN);
  const body = await r.json();
  assert.equal(body.homeId, homeId);
  deviceToken = body.deviceToken;
  assert.equal((await post('/v1/pair', {code}, {Origin: ORIGIN})).status, 404);
});

await step('device socket: bad Origin refused, bad token 4401, good token ready with Mac online', async () => {
  const evil = await open(`/v1/homes/${homeId}/device`, {origin: 'https://evil.example'});
  assert.equal(evil.opened, false);
  const noOrigin = await open(`/v1/homes/${homeId}/device`);
  assert.equal(noOrigin.opened, false);
  const bad = await open(`/v1/homes/${homeId}/device`, {origin: ORIGIN});
  assert.equal(bad.opened, true, 'allowed Origin must open (proves the header is sent)');
  bad.send({type: 'auth', token: homeSecret});
  assert.equal(await bad.waitClose(), 4401);
  device = await open(`/v1/homes/${homeId}/device`, {origin: ORIGIN});
  device.send({type: 'auth', token: deviceToken});
  const ready = await device.next(m => m.type === 'ready');
  assert.equal(ready?.mac, true);
});

await step('keep-alive ping is answered', async () => {
  device.send('ping');
  assert.equal(await device.next(m => m === 'pong'), 'pong');
});

await step('unknown commands never reach the receiver', async () => {
  device.send({type: 'cmd', id: 'test-00000001', command: 'reboot'});
  assert.equal((await device.next(m => m.id === 'test-00000001'))?.error, 'unknown_command');
  assert.equal(await mac.next(m => m.type === 'cmd', 500), null);
});

await step('allowlisted command round trip, with latency', async () => {
  const t = performance.now();
  device.send({type: 'cmd', id: 'test-00000002', command: 'right'});
  const cmd = await mac.next(m => m.type === 'cmd');
  assert.equal(cmd.command, 'right');
  mac.send({type: 'res', id: cmd.id, from: cmd.from, ok: true, latencyMs: 21});
  const res = await device.next(m => m.id === 'test-00000002');
  assert.deepEqual([res.ok, res.latencyMs], [true, 21]);
  console.log(`      round trip via relay: ${Math.round(performance.now() - t)} ms`);
});

await step('receiver status reaches devices', async () => {
  mac.send({type: 'status', tv: {state: 'connected', model: 'TEST'}});
  const s = await device.next(m => m.type === 'status');
  assert.deepEqual([s.mac, s.tv?.state], [true, 'connected']);
});

await step('Mac offline: devices told, commands answered mac_offline (never queued)', async () => {
  mac.ws.close();
  const s = await device.next(m => m.type === 'status' && m.mac === false);
  assert.ok(s);
  device.send({type: 'cmd', id: 'test-00000003', command: 'left'});
  assert.equal((await device.next(m => m.id === 'test-00000003'))?.error, 'mac_offline');
});

await step('device lifecycle: list devices, revoke one device only', async () => {
  const req = (method, p) => fetch(`${RELAY}/v1/homes/${homeId}${p}`, {method, headers: {Authorization: `Bearer ${homeSecret}`}});
  // Pair a second device so one can be revoked while the other stays.
  const {code: code2} = await (await post(`/v1/homes/${homeId}/pairing-codes`, {}, {Authorization: `Bearer ${homeSecret}`})).json();
  const second = await (await post('/v1/pair', {code: code2, name: 'Test glasses 2'}, {Origin: ORIGIN})).json();
  const list = await (await req('GET', '/devices')).json();
  assert.equal(list.devices.length, 2);
  const named = list.devices.find(d => d.name === 'Test glasses 2');
  assert.ok(named && /^[A-Za-z0-9_-]{8}$/.test(named.id));
  assert.ok(list.devices.some(d => d.online), 'the connected device is reported online');
  assert.equal((await req('POST', `/devices/${named.id}/revoke`)).status, 200);
  const after = await (await req('GET', '/devices')).json();
  assert.equal(after.devices.length, 1);
  const again = await open(`/v1/homes/${homeId}/device`, {origin: ORIGIN});
  again.send({type: 'auth', token: second.deviceToken});
  assert.equal(await again.waitClose(), 4401, 'revoked device can no longer connect');
  assert.equal((await fetch(`${RELAY}/v1/homes/${homeId}/devices`, {headers: {Authorization: `Bearer ${'x'.repeat(43)}`}})).status, 401);
  assert.equal((await fetch(`${RELAY}/v1/homes/${homeId}/devices`, {headers: {Authorization: `Bearer ${homeSecret}`, Origin: ORIGIN}})).status, 403);
});

await step('revocation closes devices and invalidates their tokens', async () => {
  const r = await post(`/v1/homes/${homeId}/revoke-devices`, {}, {Authorization: `Bearer ${homeSecret}`});
  assert.equal(r.status, 200);
  assert.equal(await device.waitClose(), 4401);
  const again = await open(`/v1/homes/${homeId}/device`, {origin: ORIGIN});
  again.send({type: 'auth', token: deviceToken});
  assert.equal(await again.waitClose(), 4401);
});

await step('deleting a home removes it: its secret and sockets stop working', async () => {
  const del = await fetch(`${RELAY}/v1/homes/${homeId}`, {method: 'DELETE', headers: {Authorization: `Bearer ${homeSecret}`}});
  assert.equal(del.status, 200);
  assert.equal((await post(`/v1/homes/${homeId}/pairing-codes`, {}, {Authorization: `Bearer ${homeSecret}`})).status, 401);
  const gone = await open(`/v1/homes/${homeId}/mac`);
  assert.equal(gone.opened, false, 'socket refused for a deleted home');
});

await step('command allowlist matches the bridge', async () => {
  const {COMMANDS} = await import('../src/commands.js');
  const bridge = await import(new URL('../../src/commands.js', import.meta.url));
  assert.deepEqual([...COMMANDS].sort(), Object.keys(bridge.COMMANDS).sort());
});

for (const [s, n, why] of results) console.log(`${s}  ${n}${why ? `\n      ${why}` : ''}`);
const failed = results.filter(r => r[0] === 'FAIL').length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
