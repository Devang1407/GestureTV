#!/usr/bin/env node
// GestureTV receiver: Mac bridge connector.
//
// Connects OUT to the GestureTV relay and hands allowlisted commands to the
// local Fire TV bridge (http://127.0.0.1:8790). Nothing on this Mac accepts
// incoming connections; the bridge, ADB and the TV stay on the local network.
// The relay protocol is documented in ../../relay/PROTOCOL.md; a future Fire TV
// receiver app speaks the same protocol and replaces this file.
//
//   node receivers/mac-bridge/connector.mjs setup --relay URL --setup-token T [--force]   create a home, save credentials
//   node receivers/mac-bridge/connector.mjs pair                             print an 8-digit pairing code
//   node receivers/mac-bridge/connector.mjs run                              connect and forward commands
//   node receivers/mac-bridge/connector.mjs revoke                           unpair all glasses
//
// Credentials live in .env.relay (git-ignored, mode 600) and are never printed.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CONFIG = process.env.GESTURETV_RELAY_CONFIG ?? path.join(ROOT, '.env.relay');
const BRIDGE = process.env.GESTURETV_BRIDGE_URL ?? 'http://127.0.0.1:8790';
const COMMANDS = new Set(['up', 'down', 'left', 'right', 'select', 'back', 'home', 'play_pause', 'volume_up', 'volume_down']);
const RECONNECT_MS = [1000, 2000, 5000, 10000];
const BRIDGE_TIMEOUT_MS = 3000;

const stamp = () => new Date().toTimeString().slice(0, 8);
const log = msg => console.log(`${stamp()}  ${msg}`);

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}

function loadConfig() {
  try {
    const entries = fs.readFileSync(CONFIG, 'utf8').split('\n').map(l => l.match(/^(\w+)=(.*)$/)).filter(Boolean);
    const c = Object.fromEntries(entries.map(m => [m[1], m[2]]));
    if (c.RELAY_URL && c.RELAY_HOME_ID && c.RELAY_HOME_SECRET) return c;
  } catch {}
  console.error(`No relay credentials. Run: node receivers/mac-bridge/connector.mjs setup`);
  process.exit(1);
}

const authHeaders = c => ({Authorization: `Bearer ${c.RELAY_HOME_SECRET}`, 'Content-Type': 'application/json'});

async function setup() {
  if (fs.existsSync(CONFIG) && !process.argv.includes('--force')) {
    console.error(`${path.basename(CONFIG)} already exists. Use --force to create a new home (all paired glasses must pair again).`);
    process.exit(1);
  }
  const relay = (arg('relay') ?? process.env.GESTURETV_RELAY_URL ?? '').replace(/\/$/, '');
  if (!/^https:\/\//.test(relay)) {
    console.error('Pass your GestureTV Worker URL: setup --relay https://<name>.<subdomain>.workers.dev');
    process.exit(1);
  }
  const setupToken = arg('setup-token') ?? process.env.GESTURETV_SETUP_TOKEN ?? '';
  if (!setupToken) {
    console.error('Pass the deployment setup token: --setup-token <token> (printed by `node scripts/setup.mjs secrets`).');
    process.exit(1);
  }
  const r = await fetch(`${relay}/v1/homes`, {method: 'POST', headers: {'Content-Type': 'application/json', Authorization: `Bearer ${setupToken}`}, body: '{}'});
  if (r.status !== 201) throw new Error(`Relay refused to create a home: HTTP ${r.status}${r.status === 401 ? ' (wrong setup token)' : ''}`);
  const {homeId, homeSecret} = await r.json();
  fs.writeFileSync(
    CONFIG,
    `# GestureTV relay credentials (local only, never commit or share)\nRELAY_URL=${relay}\nRELAY_HOME_ID=${homeId}\nRELAY_HOME_SECRET=${homeSecret}\n`,
    {mode: 0o600},
  );
  fs.chmodSync(CONFIG, 0o600);
  console.log(`Home created on ${relay}. Credentials saved to ${path.basename(CONFIG)} (mode 600, git-ignored).`);
}

async function pair() {
  const c = loadConfig();
  const r = await fetch(`${c.RELAY_URL}/v1/homes/${c.RELAY_HOME_ID}/pairing-codes`, {method: 'POST', headers: authHeaders(c), body: '{}'});
  if (!r.ok) throw new Error(`Could not get a pairing code: HTTP ${r.status}`);
  const {code, expiresAt} = await r.json();
  const pretty = `${code.slice(0, 4)} ${code.slice(4)}`;
  console.log(`\n  Pairing code:  ${pretty}\n\n  On the glasses: GestureTV → Pair TV → enter the 8 digits.`);
  console.log(`  Valid until ${new Date(expiresAt).toTimeString().slice(0, 8)}, single use.\n`);
}

async function revoke() {
  const c = loadConfig();
  const r = await fetch(`${c.RELAY_URL}/v1/homes/${c.RELAY_HOME_ID}/revoke-devices`, {method: 'POST', headers: authHeaders(c), body: '{}'});
  if (!r.ok) throw new Error(`Revoke failed: HTTP ${r.status}`);
  console.log('All paired glasses were unpaired. Pair again with: node receivers/mac-bridge/connector.mjs pair');
}

// ---------------------------------------------------------------- run
async function bridgeCommand(command, requestId) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), BRIDGE_TIMEOUT_MS);
  try {
    const r = await fetch(`${BRIDGE}/api/command`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({command, requestId, source: 'glasses'}),
      signal: controller.signal,
    });
    const body = await r.json().catch(() => ({}));
    return body.ok ? {ok: true, latencyMs: body.latencyMs} : {ok: false, error: body.error ?? `http_${r.status}`};
  } catch (err) {
    // Deliberately no retry: the bridge may already have sent the key.
    return {ok: false, error: controller.signal.aborted ? 'bridge_timeout' : 'bridge_unreachable'};
  } finally {
    clearTimeout(timer);
  }
}

async function bridgeStatus() {
  try {
    const r = await fetch(`${BRIDGE}/api/status`, {signal: AbortSignal.timeout(2000)});
    const {target} = await r.json();
    return {state: target.state, model: target.model ?? null};
  } catch {
    return {state: 'bridge_offline', model: null};
  }
}

function run() {
  const c = loadConfig();
  const url = `${c.RELAY_URL.replace(/^http/, 'ws')}/v1/homes/${c.RELAY_HOME_ID}/mac`;
  let attempt = 0;
  let lastStatus = '';

  const connect = () => {
    const ws = new WebSocket(url);
    let statusTimer = null;
    let pingTimer = null;
    let opened = false;
    let retrying = false;
    const retry = message => {
      if (retrying) return;
      retrying = true;
      clearInterval(statusTimer);
      clearInterval(pingTimer);
      const delay = RECONNECT_MS[Math.min(attempt++, RECONNECT_MS.length - 1)];
      log(`${message}; retrying in ${delay / 1000} s`);
      setTimeout(connect, delay);
    };

    const sendStatus = async (force = false) => {
      const tv = await bridgeStatus();
      const key = JSON.stringify(tv);
      if ((force || key !== lastStatus) && ws.readyState === WebSocket.OPEN) {
        lastStatus = key;
        ws.send(JSON.stringify({type: 'status', tv}));
      }
    };

    ws.onopen = () => {
      opened = true;
      ws.send(JSON.stringify({type: 'auth', token: c.RELAY_HOME_SECRET}));
    };

    ws.onmessage = async e => {
      if (e.data === 'pong') return;
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      if (msg.type === 'ready') {
        attempt = 0;
        log(`Connected to relay as this home's receiver. Bridge: ${BRIDGE}`);
        await sendStatus(true);
        statusTimer = setInterval(() => sendStatus(), 5000);
        pingTimer = setInterval(() => ws.readyState === WebSocket.OPEN && ws.send('ping'), 25_000);
        return;
      }
      if (msg.type !== 'cmd') return;
      const reply = r => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({type: 'res', id: msg.id, from: msg.from, ...r}));
      if (!COMMANDS.has(msg.command)) return reply({ok: false, error: 'unknown_command'});
      const t = performance.now();
      const result = await bridgeCommand(msg.command, msg.id);
      reply(result);
      const relayAge = typeof msg.relayAt === 'number' ? ` · relay→mac ${Math.max(0, Date.now() - msg.relayAt)} ms` : '';
      log(`${msg.command.padEnd(11)} ${result.ok ? `ok · bridge ${Math.round(result.latencyMs)} ms` : `FAILED ${result.error}`} · local ${Math.round(performance.now() - t)} ms${relayAge}`);
    };

    ws.onclose = e => {
      if (e.code === 4401) {
        console.error('Relay rejected the home credentials. Run setup again (setup --force).');
        process.exit(1);
      }
      if (e.code === 4409) {
        // Exit rather than reconnect, or two connectors would keep replacing each other.
        log('Another connector for this home took over; exiting this one.');
        process.exit(0);
      }
      retry(`Relay connection closed (${e.code})`);
    };
    // Node's WebSocket may report a refused/failed handshake only as 'error'.
    ws.onerror = () => { if (!opened) retry('Could not reach the relay'); };
  };
  connect();
}

const cmd = process.argv[2] ?? 'run';
const actions = {setup, pair, revoke, run};
if (!actions[cmd]) {
  console.log('usage: connector.mjs setup|pair|run|revoke');
  process.exit(1);
}
await actions[cmd]();
