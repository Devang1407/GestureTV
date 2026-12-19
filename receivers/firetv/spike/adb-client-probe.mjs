#!/usr/bin/env node
// SPIKE: validate the TV-local control mechanism for a standalone Fire TV
// receiver before writing the APK.
//
// A from-scratch ADB client (no `adb` binary, no dependencies): RSA auth,
// then shell commands that write key presses to the TV's evdev node, the same
// mechanism the Mac bridge already uses. The receiver app will run this exact
// protocol against 127.0.0.1:5555 from inside the TV; here it runs from the
// Mac against the TV's address to prove the protocol, the one-time
// authorization prompt, coexistence with the Mac bridge's own ADB connection,
// and latency.
//
//   node receivers/firetv/spike/adb-client-probe.mjs
//
// The TV shows "Allow USB debugging?" for this new key on first run; accept it
// on the TV. The private key is kept in .gesturetv-adbkey (git-ignored, 600).
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {keyPressShellLine, parseInputDevices, parseKeyLayout, parseKeyLayoutFiles} from '../../../src/targets/firetv/evdev.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const KEY_FILE = path.join(ROOT, '.gesturetv-adbkey');
try { process.loadEnvFile(path.join(ROOT, '.env')); } catch {}
const [host, portText = '5555'] = (process.env.FIRETV_ADDRESS ?? '').split(':');
const port = Number(portText);

// ---------------------------------------------------------------- ADB protocol
const A = {CNXN: 0x4e584e43, AUTH: 0x48545541, OPEN: 0x4e45504f, OKAY: 0x59414b4f, CLSE: 0x45534c43, WRTE: 0x45545257};
const NAMES = Object.fromEntries(Object.entries(A).map(([k, v]) => [v, k]));
const VERSION = 0x01000000;
const MAX_PAYLOAD = 4096;
const AUTH_TOKEN = 1, AUTH_SIGNATURE = 2, AUTH_RSAPUBLICKEY = 3;
const SHA1_DIGEST_INFO = Buffer.from('3021300906052b0e03021a05000414', 'hex');

function packet(cmd, arg0, arg1, data = Buffer.alloc(0)) {
  const h = Buffer.alloc(24);
  let sum = 0;
  for (const b of data) sum = (sum + b) >>> 0;
  h.writeUInt32LE(cmd, 0);
  h.writeUInt32LE(arg0 >>> 0, 4);
  h.writeUInt32LE(arg1 >>> 0, 8);
  h.writeUInt32LE(data.length, 12);
  h.writeUInt32LE(sum, 16);
  h.writeUInt32LE((cmd ^ 0xffffffff) >>> 0, 20);
  return Buffer.concat([h, data]);
}

// Android's mincrypt RSAPublicKey encoding, as adbd expects in AUTH(RSAPUBLICKEY).
function adbPublicKey(publicKey, name) {
  const jwk = publicKey.export({format: 'jwk'});
  const n = BigInt('0x' + Buffer.from(jwk.n, 'base64url').toString('hex'));
  const words = 64; // 2048-bit
  const out = Buffer.alloc(4 + 4 + words * 4 + words * 4 + 4);
  const mod32 = 1n << 32n;
  // n0inv = -1/n mod 2^32
  let inv = 1n;
  const n0 = n % mod32;
  for (let i = 0; i < 32; i++) inv = (inv * (2n - n0 * inv)) % mod32;
  const n0inv = (mod32 - inv) % mod32;
  const rr = (1n << 4096n) % n;
  out.writeUInt32LE(words, 0);
  out.writeUInt32LE(Number(n0inv), 4);
  for (let i = 0; i < words; i++) {
    out.writeUInt32LE(Number((n >> BigInt(32 * i)) & 0xffffffffn), 8 + i * 4);
    out.writeUInt32LE(Number((rr >> BigInt(32 * i)) & 0xffffffffn), 8 + words * 4 + i * 4);
  }
  out.writeInt32LE(Number(BigInt('0x' + Buffer.from(jwk.e, 'base64url').toString('hex'))), 8 + words * 8);
  return Buffer.from(`${out.toString('base64')} ${name}\0`);
}

function loadKey() {
  if (fs.existsSync(KEY_FILE)) return crypto.createPrivateKey(fs.readFileSync(KEY_FILE));
  const {privateKey} = crypto.generateKeyPairSync('rsa', {modulusLength: 2048, publicExponent: 65537});
  fs.writeFileSync(KEY_FILE, privateKey.export({type: 'pkcs8', format: 'pem'}), {mode: 0o600});
  return privateKey;
}

class AdbConnection {
  #sock; #buf = Buffer.alloc(0); #waiters = []; #queue = [];
  constructor(sock) {
    this.#sock = sock;
    sock.on('data', d => { this.#buf = Buffer.concat([this.#buf, d]); this.#drain(); });
  }
  #drain() {
    while (this.#buf.length >= 24) {
      const len = this.#buf.readUInt32LE(12);
      if (this.#buf.length < 24 + len) return;
      const p = {cmd: this.#buf.readUInt32LE(0), arg0: this.#buf.readUInt32LE(4), arg1: this.#buf.readUInt32LE(8), data: this.#buf.subarray(24, 24 + len)};
      this.#buf = this.#buf.subarray(24 + len);
      const w = this.#waiters.shift();
      if (w) w(p); else this.#queue.push(p);
    }
  }
  read(timeoutMs = 5000) {
    if (this.#queue.length) return Promise.resolve(this.#queue.shift());
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.#waiters.splice(this.#waiters.indexOf(done), 1); reject(new Error('timeout')); }, timeoutMs);
      const done = p => { clearTimeout(t); resolve(p); };
      this.#waiters.push(done);
    });
  }
  send(...args) { this.#sock.write(packet(...args)); }
  close() { this.#sock.destroy(); }
}

async function connect(key) {
  const sock = net.connect({host, port});
  await new Promise((res, rej) => { sock.once('connect', res); sock.once('error', rej); });
  sock.setNoDelay(true);
  const c = new AdbConnection(sock);
  c.send(A.CNXN, VERSION, MAX_PAYLOAD, Buffer.from('host::gesturetv-probe\0'));
  let sentSignature = false;
  for (;;) {
    const p = await c.read(sentSignature === 'pubkey' ? 60_000 : 5000);
    if (p.cmd === A.CNXN) return {c, banner: p.data.toString().replace(/\0/g, '')};
    if (p.cmd !== A.AUTH || p.arg0 !== AUTH_TOKEN) throw new Error(`unexpected ${NAMES[p.cmd] ?? p.cmd}`);
    if (!sentSignature) {
      const sig = crypto.privateEncrypt({key, padding: crypto.constants.RSA_PKCS1_PADDING}, Buffer.concat([SHA1_DIGEST_INFO, p.data]));
      c.send(A.AUTH, AUTH_SIGNATURE, 0, sig);
      sentSignature = true;
    } else {
      console.log('  Key not yet authorized. On the TV, choose "Always allow from this computer" and OK (waiting up to 60 s)…');
      c.send(A.AUTH, AUTH_RSAPUBLICKEY, 0, adbPublicKey(crypto.createPublicKey(key), 'gesturetv@receiver-probe'));
      sentSignature = 'pubkey';
    }
  }
}

// Run one shell command on its own stream; returns output and timing.
let nextLocal = 1;
async function shell(c, command) {
  const local = nextLocal++;
  const t = performance.now();
  c.send(A.OPEN, local, 0, Buffer.from(`shell:${command}\0`));
  let remote = 0, out = '';
  for (;;) {
    const p = await c.read();
    if (p.arg1 !== local) continue;
    if (p.cmd === A.OKAY) remote = p.arg0;
    else if (p.cmd === A.WRTE) { out += p.data.toString(); c.send(A.OKAY, local, p.arg0); }
    else if (p.cmd === A.CLSE) { if (remote) c.send(A.CLSE, local, remote); return {out, ms: performance.now() - t}; }
  }
}

// ---------------------------------------------------------------- probe
const volume = async c => Number((await shell(c, "dumpsys audio | grep -A4 '^- STREAM_MUSIC' | grep -o '2 (speaker): [0-9]*'")).out.split(':').pop());

console.log(`ADB client probe → ${host}:${port}`);
const key = loadKey();
const t0 = performance.now();
const {c, banner} = await connect(key);
console.log(`  connected and authorized (${Math.round(performance.now() - t0)} ms): ${banner.slice(0, 60)}`);

const devices = parseInputDevices((await shell(c, 'cat /proc/bus/input/devices')).out);
const kbd = devices.find(d => d.name === 'amzkeyboard');
const layouts = parseKeyLayoutFiles((await shell(c, 'dumpsys input | grep -E "^ +(Path|KeyLayoutFile):"')).out);
const devPath = `/dev/input/${kbd?.event}`;
const kl = parseKeyLayout((await shell(c, `cat ${layouts.get(devPath)}`)).out);
console.log(`  input device ${devPath} (amzkeyboard); 114→${kl.get(114)}, 115→${kl.get(115)}`);

const before = await volume(c);
const up = await shell(c, keyPressShellLine(devPath, 115, 16));
await new Promise(r => setTimeout(r, 500));
const mid = await volume(c);
const down = await shell(c, keyPressShellLine(devPath, 114, 16));
await new Promise(r => setTimeout(r, 500));
const after = await volume(c);
console.log(`  volume ${before} → ${mid} → ${after}   (up ${Math.round(up.ms)} ms, down ${Math.round(down.ms)} ms per shell exec)`);

const samples = [];
for (let i = 0; i < 10; i++) samples.push((await shell(c, 'true')).ms);
samples.sort((a, b) => a - b);
console.log(`  shell exec round trip (10 samples): median ${Math.round(samples[5])} ms, max ${Math.round(samples[9])} ms`);
const pass = mid === before + 1 && after === before;
console.log(pass ? 'PASS: authorized ADB client injected keys via evdev.' : 'FAIL: volume did not change as expected.');
c.close();
process.exit(pass ? 0 : 1);
