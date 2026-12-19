#!/usr/bin/env node
// EXPERIMENT: Fire TV's built-in (unofficial) remote-control REST API on port 8080.
//
// Standalone: no ADB, no bridge code. Credentials (client token + the TV's
// certificate fingerprint) are stored only in .env.firetv-api (git-ignored,
// mode 600) and are never printed. Results without secrets go to
// .firetv-api-results.json (git-ignored).
//
//   node tools/firetv-api-probe.mjs status          read-only checks
//   node tools/firetv-api-probe.mjs pair            show PIN on TV, enter it here
//   node tools/firetv-api-probe.mjs test            guided command test (watch the TV)
//   node tools/firetv-api-probe.mjs wake            DIAL wake call (port 8009)
//
// The API key below is a fixed constant used by Amazon's Fire TV mobile app and
// published by community reverse-engineering; it is not a secret. Real
// authorization is the per-client token obtained by PIN pairing.
import fs from 'node:fs';
import https from 'node:https';
import http from 'node:http';
import path from 'node:path';
import readline from 'node:readline/promises';
import {fileURLToPath} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SECRETS = path.join(ROOT, '.env.firetv-api');
const RESULTS = path.join(ROOT, '.firetv-api-results.json');
const API_KEY = '0987654321';
const TIMEOUT_MS = 5000;

try { process.loadEnvFile(path.join(ROOT, '.env')); } catch {}
const host = (process.env.FIRETV_ADDRESS || '').split(':')[0];
if (!/^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}(\.\d{1,3})?$/.test(host)) {
  console.error('FIRETV_ADDRESS in .env must be the TV\'s private LAN address.');
  process.exit(1);
}

function loadSecrets() {
  try {
    return Object.fromEntries(fs.readFileSync(SECRETS, 'utf8').split('\n')
      .map(l => l.match(/^(\w+)=(.*)$/)).filter(Boolean).map(m => [m[1], m[2]]));
  } catch {
    return {};
  }
}
function saveSecrets(values) {
  const body = Object.entries(values).map(([k, v]) => `${k}=${v}`).join('\n') + '\n';
  fs.writeFileSync(SECRETS, `# Fire TV API pairing (local only, never commit)\n${body}`, {mode: 0o600});
  fs.chmodSync(SECRETS, 0o600);
}

let secrets = loadSecrets();

// TLS. The TV's certificate chains to Amazon's internal "Turnstile Server"
// root, which no public trust store has, and the leaf is not issued to the IP.
// So: at pairing, capture the root and the leaf's fingerprint (trust on first
// use). Afterwards trust only that root and require that exact leaf, checked
// during the handshake, so a mismatch kills the connection before any command
// is sent. Resumed TLS sessions skip the check, which is safe: they can only
// resume a session that passed it.
const toPem = der => `-----BEGIN CERTIFICATE-----\n${der.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`;

function makeAgent() {
  const pin = secrets.FIRETV_API_CERT_SHA256;
  const ca = secrets.FIRETV_API_CA_B64 && Buffer.from(secrets.FIRETV_API_CA_B64, 'base64').toString('utf8');
  if (pin && ca) {
    return new https.Agent({
      keepAlive: true, // warm connection, like a real remote would use
      maxSockets: 1,
      ca,
      rejectUnauthorized: true,
      checkServerIdentity: (_host, cert) =>
        cert.fingerprint256 === pin ? undefined : new Error('TV certificate does not match the one pinned at pairing; refusing.'),
    });
  }
  // Bootstrap (pairing): nothing trusted yet; full handshakes so the chain can be read.
  return new https.Agent({keepAlive: true, maxSockets: 1, rejectUnauthorized: false, maxCachedSessions: 0});
}
let agent = makeAgent();
const strict = () => Boolean(secrets.FIRETV_API_CERT_SHA256 && secrets.FIRETV_API_CA_B64);

function readChain(socket) {
  const leaf = socket.getPeerCertificate(true);
  if (!leaf?.raw) return null;
  let root = leaf;
  while (root.issuerCertificate && root.issuerCertificate !== root && root.issuerCertificate.raw) root = root.issuerCertificate;
  return {fingerprint: leaf.fingerprint256, rootB64: Buffer.from(toPem(root.raw)).toString('base64'), selfSignedRoot: root.issuerCertificate === root};
}

function request(method, urlPath, {body, token = secrets.FIRETV_API_TOKEN} = {}) {
  return new Promise(resolve => {
    const start = performance.now();
    const headers = {'X-Api-Key': API_KEY, 'Content-Type': 'application/json; charset=utf-8'};
    if (token) headers['X-Client-Token'] = token;
    const payload = body === undefined ? undefined : JSON.stringify(body);
    if (payload) headers['Content-Length'] = Buffer.byteLength(payload);
    else if (method === 'POST') headers['Content-Length'] = 0;
    let chain = null;
    const req = https.request({host, port: 8080, method, path: urlPath, headers, agent, timeout: TIMEOUT_MS}, res => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(data); } catch {}
        resolve({ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, ms: performance.now() - start, json, text: data.slice(0, 200), chain});
      });
    });
    if (!strict()) req.on('socket', socket => socket.once('secureConnect', () => { chain = readChain(socket); }));
    req.on('timeout', () => req.destroy(new Error(`timed out after ${TIMEOUT_MS} ms (TV asleep? try: wake)`)));
    req.on('error', err => resolve({ok: false, status: 0, ms: performance.now() - start, error: err.message}));
    if (payload) req.write(payload);
    req.end();
  });
}

// One-time upgrade for a pairing made before the root was captured: read the
// chain once, accept it only if the leaf matches the fingerprint pinned at
// pairing, then switch to strict verification.
async function upgradeTrust() {
  if (strict() || !secrets.FIRETV_API_CERT_SHA256) return;
  const r = await request('GET', '/v1/FireTV/status');
  if (!r.chain?.selfSignedRoot || r.chain.fingerprint !== secrets.FIRETV_API_CERT_SHA256) {
    console.error('Could not confirm the TV certificate against the pairing pin; not upgrading trust. Re-pair.');
    process.exit(1);
  }
  saveSecrets({...secrets, FIRETV_API_CA_B64: r.chain.rootB64});
  secrets = loadSecrets();
  agent.destroy();
  agent = makeAgent();
  console.log('Trust upgraded: TV root captured; leaf pin now enforced during the TLS handshake.');
}

const fmt = r => (r.status ? `HTTP ${r.status}` : r.error) + ` · ${Math.round(r.ms)} ms`;
// Never print anything that might be a token: show only safe, known fields.
const safe = obj => JSON.stringify(obj, (k, v) => (/token|description/i.test(k) ? '[hidden]' : v));

async function status() {
  const s = await request('GET', '/v1/FireTV/status');
  console.log(`GET /v1/FireTV/status   ${fmt(s)}  ${s.json ? safe(s.json).slice(0, 300) : s.text ?? ''}`);
  const c = await request('GET', '/v1/FireTV');
  console.log(`GET /v1/FireTV          ${fmt(c)}`);
  if (c.json) {
    for (const [k, v] of Object.entries(c.json)) {
      if (/token|serial|dsn|mac|account|customer|name/i.test(k)) continue; // skip identifiers
      console.log(`    ${k}: ${typeof v === 'object' ? JSON.stringify(v).slice(0, 120) : v}`);
    }
  } else if (c.text) console.log(`    ${c.text}`);
  console.log(`paired: ${secrets.FIRETV_API_TOKEN ? 'yes (token stored locally)' : 'no'}`);
  return {status: s, caps: c};
}

async function wake() {
  return new Promise(resolve => {
    const start = performance.now();
    const req = http.request({host, port: 8009, method: 'POST', path: '/apps/FireTVRemote', headers: {'Content-Length': 0}, timeout: TIMEOUT_MS}, res => {
      res.resume();
      res.on('end', () => { console.log(`DIAL wake: HTTP ${res.statusCode} · ${Math.round(performance.now() - start)} ms`); resolve(res.statusCode); });
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', e => { console.log(`DIAL wake failed: ${e.message}`); resolve(0); });
    req.end();
  });
}

async function pair() {
  if (!process.stdin.isTTY) {
    console.error('Run pairing in your own Terminal so the PIN and token stay out of logs.');
    process.exit(1);
  }
  const rl = readline.createInterface({input: process.stdin, output: process.stdout});
  secrets = {};
  agent.destroy();
  agent = makeAgent(); // bootstrap: read the chain on this first contact
  const shown = await request('POST', '/v1/FireTV/pin/display', {body: {friendlyName: 'GestureTV'}, token: null});
  if (!shown.ok) {
    console.error(`Could not request a PIN: ${fmt(shown)} ${shown.text ?? ''}`);
    process.exit(1);
  }
  const pinText = (await rl.question('A 4-digit PIN should be on the TV now. Enter it: ')).trim();
  rl.close();
  if (!/^\d{4,8}$/.test(pinText)) {
    console.error('That does not look like a PIN.');
    process.exit(1);
  }
  for (let attempt = 1; attempt <= 3; attempt++) {
    const v = await request('POST', '/v1/FireTV/pin/verify', {body: {pin: pinText}, token: null});
    const token = v.json?.description;
    if (v.ok && typeof token === 'string' && token && token !== 'OK') {
      const chain = shown.chain ?? v.chain;
      if (!chain?.selfSignedRoot) {
        console.error('Could not read the TV certificate chain; not saving.');
        process.exit(1);
      }
      saveSecrets({FIRETV_API_TOKEN: token, FIRETV_API_CERT_SHA256: chain.fingerprint, FIRETV_API_CA_B64: chain.rootB64});
      console.log(`Paired. Token saved to ${path.basename(SECRETS)} (mode 600, git-ignored). Certificate pinned.`);
      return;
    }
    if (!v.ok) {
      console.error(`Verify failed: ${fmt(v)}`);
      process.exit(1);
    }
    await new Promise(r => setTimeout(r, 1000));
  }
  console.error('The TV did not issue a token. Run pair again for a new PIN.');
  process.exit(1);
}

// ---------------------------------------------------------------- guided test
const STEP_GAP_MS = 600; // between presses, well above the 220 ms community guidance

async function press(action, endpoint = '/v1/FireTV') {
  const r = await request('POST', `${endpoint}?action=${action}`);
  console.log(`  ${action.padEnd(11)} ${fmt(r)}${r.ok ? '' : `  ${r.text ?? ''}`}`);
  return {action, ok: r.ok, status: r.status, ms: Math.round(r.ms), error: r.error};
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function test() {
  if (!secrets.FIRETV_API_TOKEN) {
    console.error('Not paired yet: run `node tools/firetv-api-probe.mjs pair` first.');
    process.exit(1);
  }
  if (!process.stdin.isTTY) {
    console.error('Run the guided test in your own Terminal; it asks what you saw on the TV.');
    process.exit(1);
  }
  const rl = readline.createInterface({input: process.stdin, output: process.stdout});
  const ask = async q => /^y/i.test((await rl.question(`  → ${q} [y/n] `)).trim());
  const wait = q => rl.question(`\n${q}\n  Press Enter to start…`);
  const results = {startedAt: new Date().toISOString(), steps: [], presses: []};
  const record = (name, presses, observed) => {
    results.steps.push({name, observed, ok: presses.every(p => p.ok)});
    results.presses.push(...presses);
  };

  const caps = await request('GET', '/v1/FireTV');
  results.volumeSupportedFlag = caps.json?.isVolumeControlsSupported ?? null;
  results.volumeLevelOfSupport = caps.json?.volumeCapabilityLevelOfSupport ?? null;
  console.log(`Volume capability reported by TV: ${results.volumeSupportedFlag} (${results.volumeLevelOfSupport ?? 'n/a'})`);

  await wait('STEP 1 — D-pad. Go to the Fire TV home screen with your normal remote, then watch the TV.\n  Expect: focus moves RIGHT 2, DOWN 1, LEFT 2, UP 1 (back where it started).');
  const dpad = [];
  for (const a of ['dpad_right', 'dpad_right', 'dpad_down', 'dpad_left', 'dpad_left', 'dpad_up']) { dpad.push(await press(a)); await sleep(STEP_GAP_MS); }
  record('dpad', dpad, {
    right: await ask('Did focus move right twice?'),
    down: await ask('Then down once?'),
    left: await ask('Then left twice?'),
    up: await ask('Then up once, ending where it started?'),
  });

  await wait('STEP 2 — Select and Back. With your remote, put focus on a tile that is safe to open (e.g. an app or Settings).');
  const sel = [await press('select')];
  const opened = await ask('Did the focused item open?');
  await sleep(STEP_GAP_MS);
  sel.push(await press('back'));
  record('select_back', sel, {selectOpened: opened, backReturned: await ask('Did Back return to the previous screen?')});

  await wait('STEP 3 — Home. Open any app or menu with your remote (or stay where you are).');
  const home = [await press('home')];
  record('home', home, {homeShown: await ask('Is the Fire TV home screen showing?')});

  await wait('STEP 4 — Volume. Watch for the TV volume indicator. Expect: up 1, then down 1.');
  const vol = [await press('volume_up')];
  const up = await ask('Did the volume go UP one step?');
  await sleep(STEP_GAP_MS);
  vol.push(await press('volume_down'));
  record('volume', vol, {up, down: await ask('Did it go back DOWN one step?')});

  await wait('STEP 5 — Play/Pause. Start playing any video (e.g. YouTube) with your remote.');
  const media = [await press('play', '/v1/media')];
  const paused = await ask('Did playback pause?');
  await sleep(1500);
  media.push(await press('play', '/v1/media'));
  record('play_pause', media, {paused, resumed: await ask('Did playback resume?')});

  await wait('STEP 6 — Reliability. Go back to the home screen. 20 rounds of RIGHT then LEFT (net zero), one press every 400 ms.');
  const loop = [];
  for (let i = 0; i < 20; i++) {
    loop.push(await press('dpad_right')); await sleep(400);
    loop.push(await press('dpad_left')); await sleep(400);
  }
  record('reliability_40', loop, {endedWhereStarted: await ask('Did focus end on the same tile it started on (no missed or doubled moves)?')});
  rl.close();

  const ms = results.presses.filter(p => p.ok).map(p => p.ms).sort((a, b) => a - b);
  const q = f => ms[Math.min(ms.length - 1, Math.floor(f * ms.length))];
  results.summary = {
    presses: results.presses.length,
    failures: results.presses.filter(p => !p.ok).length,
    latencyMs: ms.length ? {min: ms[0], median: q(0.5), p95: q(0.95), max: ms.at(-1)} : null,
  };
  fs.writeFileSync(RESULTS, JSON.stringify(results, null, 2) + '\n');
  console.log(`\nDone. ${results.summary.presses} presses, ${results.summary.failures} failed. Latency ${JSON.stringify(results.summary.latencyMs)}`);
  console.log(`Results (no secrets) saved to ${path.basename(RESULTS)}`);
}

const cmd = process.argv[2];
if (cmd === 'status' || cmd === 'test') await upgradeTrust();
if (cmd === 'status') await status();
else if (cmd === 'wake') await wake();
else if (cmd === 'pair') await pair();
else if (cmd === 'test') await test();
else {
  console.log('usage: node tools/firetv-api-probe.mjs status|pair|test|wake');
  process.exit(cmd ? 1 : 0);
}
agent.destroy();
