#!/usr/bin/env node
// Stability test for the Fire TV native remote API (port 8080), read-only.
// Polls GET /v1/FireTV/status every INTERVAL s for MINUTES minutes on a fresh
// TLS connection each time (no lingering keep-alive sockets). On a failure it
// sends the DIAL wake call and records whether the next poll recovers.
// Uses the token paired by tools/firetv-api-probe.mjs; never prints it.
//   node tools/firetv-api-soak.mjs [--minutes 30] [--interval 20]
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i === -1 ? d : Number(process.argv[i + 1]); };
const MINUTES = arg('minutes', 30);
const INTERVAL_S = arg('interval', 20);
const LOG = path.join(ROOT, '.firetv-api-soak.jsonl');

try { process.loadEnvFile(path.join(ROOT, '.env')); } catch {}
const host = (process.env.FIRETV_ADDRESS || '').split(':')[0];
const secrets = Object.fromEntries(fs.readFileSync(path.join(ROOT, '.env.firetv-api'), 'utf8').split('\n')
  .map(l => l.match(/^(\w+)=(.*)$/)).filter(Boolean).map(m => [m[1], m[2]]));

function status() {
  return new Promise(resolve => {
    const start = performance.now();
    const agent = new https.Agent({keepAlive: false, maxCachedSessions: 0, rejectUnauthorized: false});
    const req = https.request({host, port: 8080, path: '/v1/FireTV/status', method: 'GET', agent, timeout: 4000,
      headers: {'X-Api-Key': '0987654321', 'X-Client-Token': secrets.FIRETV_API_TOKEN, 'Content-Type': 'application/json; charset=utf-8'}}, res => {
      res.resume();
      res.on('end', () => resolve({ok: res.statusCode === 200, status: res.statusCode, ms: Math.round(performance.now() - start)}));
    });
    let pinned = true;
    req.on('socket', s => s.once('secureConnect', () => { pinned = s.getPeerCertificate()?.fingerprint256 === secrets.FIRETV_API_CERT_SHA256; }));
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', e => resolve({ok: false, status: 0, ms: Math.round(performance.now() - start), error: e.message, pinned}));
    req.end();
  });
}

function wake() {
  return new Promise(resolve => {
    const req = http.request({host, port: 8009, path: '/apps/FireTVRemote', method: 'POST', headers: {'Content-Length': 0}, timeout: 4000}, res => { res.resume(); resolve(res.statusCode); });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(0));
    req.end();
  });
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const end = Date.now() + MINUTES * 60_000;
let polls = 0, failures = 0, recovered = 0, firstFailureAt = null;
const lat = [];
fs.writeFileSync(LOG, '');
console.log(`Soak: ${MINUTES} min, every ${INTERVAL_S} s → ${path.basename(LOG)}`);
while (Date.now() < end) {
  const r = await status();
  polls++;
  const entry = {t: new Date().toTimeString().slice(0, 8), ...r};
  if (r.ok) lat.push(r.ms);
  else {
    failures++;
    firstFailureAt ??= entry.t;
    entry.wake = await wake();
    await sleep(5000);
    const again = await status();
    entry.afterWake = again;
    if (again.ok) recovered++;
  }
  fs.appendFileSync(LOG, JSON.stringify(entry) + '\n');
  console.log(`${entry.t} ${r.ok ? `ok ${r.ms} ms` : `FAIL ${r.error ?? r.status} → wake ${entry.wake} → ${entry.afterWake.ok ? 'recovered' : 'still failing'}`}`);
  await sleep(INTERVAL_S * 1000);
}
lat.sort((a, b) => a - b);
const summary = {polls, failures, recoveredAfterWake: recovered, firstFailureAt, medianMs: lat[Math.floor(lat.length / 2)] ?? null, maxMs: lat.at(-1) ?? null};
fs.appendFileSync(LOG, JSON.stringify({summary}) + '\n');
console.log('SUMMARY', JSON.stringify(summary));
