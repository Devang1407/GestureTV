#!/usr/bin/env node
// GestureTV guided setup. Dependency-free; every step is a separate subcommand
// with flags, so a person or an AI coding agent can run them one at a time.
//
//   node scripts/setup.mjs check                       prerequisites
//   node scripts/setup.mjs deploy [--name gesturetv]   build + audit + deploy app & relay to YOUR Cloudflare
//   node scripts/setup.mjs tv --tv 192.168.x.y [--apk path] [--pin 1234] [--skip-api-pair]
//                                                      install + provision the Fire TV receiver
//   node scripts/setup.mjs pair [--qr]                 glasses URL, Meta deep link, pairing code from the TV
//   node scripts/setup.mjs devices                     glasses paired with the TV
//   node scripts/setup.mjs revoke [--device <id>]      unpair one device, or all
//   node scripts/setup.mjs secrets                     print this deployment's setup token
//   node scripts/setup.mjs fetch-apk                   download + verify the release APK only
//
// Non-secret results (Worker URL, TV address) are kept in .gesturetv.json and
// the deployment's setup token in .gesturetv.secrets.json (both git-ignored,
// the latter mode 600). The relay home secret and TV API token are created on
// the TV itself and never pass through this tool.
import {execFileSync, spawn, spawnSync} from 'node:child_process';
import crypto from 'node:crypto';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import {fileURLToPath} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE = path.join(ROOT, '.gesturetv.json');
const WRANGLER = ['--yes', 'wrangler@4.30.0'];
const SECRETS = path.join(ROOT, '.gesturetv.secrets.json');
const RELEASE = JSON.parse(fs.readFileSync(path.join(ROOT, 'receivers/firetv/release.json'), 'utf8'));
const LOCAL_RELEASE_APK = path.join(ROOT, 'receivers/firetv/app/build/release', RELEASE.apk);
const PKG = 'dev.gesturetv.receiver';

const args = process.argv.slice(2);
const cmd = args[0];
const flag = name => args.includes(`--${name}`);
const opt = name => { const i = args.indexOf(`--${name}`); return i === -1 ? undefined : args[i + 1]; };
const state = (() => { try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { return {}; } })();
const save = patch => fs.writeFileSync(STATE, JSON.stringify(Object.assign(state, patch), null, 2) + '\n');
const secrets = (() => { try { return JSON.parse(fs.readFileSync(SECRETS, 'utf8')); } catch { return {}; } })();
const saveSecrets = patch => {
  fs.writeFileSync(SECRETS, JSON.stringify(Object.assign(secrets, patch), null, 2) + '\n', {mode: 0o600});
  fs.chmodSync(SECRETS, 0o600);
};
const setupTokenFor = name => secrets.setupTokens?.[name];
const sha256File = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const step = msg => console.log(`\n▶ ${msg}`);
const fail = msg => { console.error(`✗ ${msg}`); process.exit(1); };

function has(command, testArgs = ['--version']) {
  return spawnSync(command, testArgs, {stdio: 'ignore'}).status === 0;
}
function run(command, commandArgs, opts = {}) {
  return execFileSync(command, commandArgs, {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts});
}

// ---------------------------------------------------------------- check
function check() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  const rows = [
    ['Node.js ≥ 22.14', major > 22 || (major === 22 && minor >= 14)],
    ['adb (Android platform-tools)', has('adb', ['version'])],
    ['npx', has('npx')],
  ];
  let wrangler = false;
  try { wrangler = /logged in/i.test(run('npx', [...WRANGLER, 'whoami'], {cwd: path.join(ROOT, 'relay')})); } catch {}
  rows.push(['Cloudflare login (npx wrangler@4.30.0 login)', wrangler]);
  for (const [name, ok] of rows) console.log(`${ok ? '✓' : '✗'} ${name}`);
  const local = opt('apk') ?? (fs.existsSync(LOCAL_RELEASE_APK) ? LOCAL_RELEASE_APK : null);
  console.log(local ? `✓ Receiver APK: ${path.relative(ROOT, local)}` : `• Receiver APK: will download release ${RELEASE.version} and verify its SHA-256`);
  if (!wrangler) console.log('  Cloudflare: run `npx --yes wrangler@4.30.0 login` (opens a browser; free account is enough).');
  return rows.slice(0, 4).every(r => r[1]);
}

// ---------------------------------------------------------------- deploy
async function deploy() {
  const name = opt('name') ?? state.workerName ?? 'gesturetv';
  if (!/^[a-z0-9-]{1,63}$/.test(name)) fail('Worker name: lowercase letters, digits and dashes only');
  const glasses = path.join(ROOT, 'glasses');
  step('Installing and building the glasses app');
  if (!fs.existsSync(path.join(glasses, 'node_modules'))) execFileSync('npm', ['ci'], {cwd: glasses, stdio: 'inherit'});
  execFileSync('npm', ['run', 'build'], {cwd: glasses, stdio: 'inherit'});
  step('Auditing the build for private addresses and secrets');
  execFileSync('npm', ['run', 'audit'], {cwd: glasses, stdio: 'inherit'});
  step(`Deploying Worker "${name}" (app + relay) to your Cloudflare account`);
  const env = {...process.env};
  if (opt('account-id')) env.CLOUDFLARE_ACCOUNT_ID = opt('account-id');
  const relayDir = path.join(ROOT, 'relay');
  // Inherit stdin so first-time prompts (e.g. registering a workers.dev subdomain) work.
  const {code: exit, text: out} = await new Promise(resolve => {
    const child = spawn('npx', [...WRANGLER, 'deploy', '--name', name], {cwd: relayDir, env, stdio: ['inherit', 'pipe', 'pipe']});
    let text = '';
    child.stdout.on('data', d => { process.stdout.write(d); text += d; });
    child.stderr.on('data', d => { process.stderr.write(d); text += d; });
    child.on('close', code => resolve({code, text}));
  });
  if (exit !== 0) {
    if (/register a workers\.dev subdomain/.test(out)) {
      fail('This Cloudflare account has no workers.dev subdomain yet. Run this step in a terminal and answer "yes" '
        + 'when Wrangler offers to register one, or choose it in the Cloudflare dashboard (Workers & Pages), then rerun deploy.');
    }
    if (/More than one account available/.test(out)) {
      fail('Several Cloudflare accounts are available. Rerun with --account-id <id> (see `npx --yes wrangler@4.30.0 whoami`).');
    }
    fail(`wrangler deploy failed (exit ${exit}).`);
  }
  const url = out.match(/https:\/\/[a-z0-9.-]+\.workers\.dev/)?.[0];
  if (!url) fail('Could not find the workers.dev URL in the deploy output.');

  // Home creation requires this deployment's setup token (a Worker secret).
  let token = setupTokenFor(name);
  if (!token || flag('rotate-setup-token')) {
    token = crypto.randomBytes(32).toString('base64url');
    saveSecrets({setupTokens: {...(secrets.setupTokens ?? {}), [name]: token}});
  }
  step('Setting the deployment setup token (Worker secret SETUP_TOKEN)');
  const put = spawnSync('npx', [...WRANGLER, 'secret', 'put', 'SETUP_TOKEN', '--name', name], {cwd: relayDir, env, input: token, encoding: 'utf8'});
  if (put.status !== 0) fail(`Could not set SETUP_TOKEN: ${(put.stderr || put.stdout).trim().split('\n').pop()}`);
  let probe = null;
  for (let i = 0; i < 10 && !probe?.setup; i++) {
    probe = await fetch(`${url}/v1/`).then(r => r.json()).catch(() => null);
    if (!probe?.setup) await new Promise(r => setTimeout(r, 2000));
  }
  if (probe?.service !== 'gesturetv-relay' || !probe.setup) fail(`Deployed, but ${url}/v1/ is not ready yet. Retry in a minute.`);
  save({workerName: name, workerUrl: url});
  console.log(`\n✓ GestureTV is live: ${url}\n  Next: node scripts/setup.mjs tv --tv <your TV's IP address>`);
}

// ---------------------------------------------------------------- tv
function adb(serial, ...a) {
  return run('adb', ['-s', serial, ...a]);
}
function broadcast(serial, action, extras = []) {
  const out = adb(serial, 'shell', 'am', 'broadcast', '-f', '32', '-n', `${PKG}/.ProvisionReceiver`, '-a', `${PKG}.${action}`, ...extras);
  // `am` prints: Broadcast completed: result=0, data="…" (data may itself contain quotes).
  return out.match(/data="(.*)"\s*$/s)?.[1] ?? '';
}

async function tv() {
  const relay = (opt('relay') ?? state.workerUrl ?? '').replace(/\/$/, '');
  if (!/^https:\/\//.test(relay)) fail('No Worker URL. Run `deploy` first, or pass --relay https://…');
  const host = opt('tv') ?? state.tvAddress;
  if (!host || !/^[\w.-]+(:\d+)?$/.test(host)) fail('Pass --tv <IP address of the Fire TV>');
  const serial = host.includes(':') ? host : `${host}:5555`;
  const name = state.workerUrl === relay ? state.workerName : opt('name') ?? state.workerName;
  const setupToken = opt('setup-token') ?? setupTokenFor(name);
  if (!setupToken) fail('No setup token for this Worker. Run `deploy` first (or pass --setup-token).');
  const apk = await resolveApk();

  step(`Connecting to the TV over ADB (${serial})`);
  console.log('  If the TV asks "Allow USB debugging?", choose Always allow and OK.');
  const connected = run('adb', ['connect', serial]);
  if (!/connected/.test(connected)) fail(`adb connect failed: ${connected.trim()}`);
  for (let i = 0; i < 30 && !/\bdevice\b/.test(run('adb', ['devices']).split('\n').find(l => l.startsWith(serial)) ?? ''); i++) {
    await new Promise(r => setTimeout(r, 2000));
  }
  save({tvAddress: host});

  step('Installing the GestureTV receiver');
  console.log(adb(serial, 'install', '-r', apk).trim().split('\n').pop());

  step('Pointing the receiver at your Worker');
  const provisioned = broadcast(serial, 'PROVISION', ['--es', 'relay_url', relay, '--es', 'setup_token', setupToken]);
  if (provisioned !== 'ok') fail(`Provisioning failed: ${provisioned}`);
  save({tvRelay: relay});
  console.log('  ok (the TV creates its own relay home; its secret never leaves the TV)');

  if (!flag('skip-api-pair')) {
    step("Pairing with the TV's remote-control service");
    const shown = broadcast(serial, 'API_PAIR_START');
    if (shown !== 'pin_shown') fail(`Could not show a PIN on the TV: ${shown}`);
    let pin = opt('pin');
    if (!pin) {
      const rl = readline.createInterface({input: process.stdin, output: process.stdout});
      pin = (await rl.question('  Enter the 4-digit PIN shown on the TV: ')).trim();
      rl.close();
    }
    const verified = broadcast(serial, 'API_PAIR_VERIFY', ['--es', 'pin', pin]);
    if (verified !== 'paired') fail(`PIN pairing failed: ${verified}`);
    console.log('  paired');
  }
  console.log('\n✓ TV receiver ready. Next: node scripts/setup.mjs pair');
}

// The APK to install: --apk, else a local release build, else the published
// release (downloaded once and verified against receivers/firetv/release.json).
async function resolveApk() {
  const given = opt('apk') ?? (fs.existsSync(LOCAL_RELEASE_APK) ? LOCAL_RELEASE_APK : null);
  if (given) {
    if (!fs.existsSync(given)) fail(`APK not found: ${given}`);
    const official = sha256File(given) === RELEASE.sha256;
    console.log(`  APK: ${given.startsWith(ROOT) ? path.relative(ROOT, given) : given} (${official ? `matches release ${RELEASE.version}` : 'local build, not the published release'})`);
    return given;
  }
  const cache = path.join(os.homedir(), '.gesturetv', 'cache');
  const file = path.join(cache, RELEASE.apk);
  if (!fs.existsSync(file) || sha256File(file) !== RELEASE.sha256) {
    step(`Downloading receiver ${RELEASE.version}`);
    const res = await fetch(opt('apk-url') ?? RELEASE.url);
    if (!res.ok) fail(`Download failed: HTTP ${res.status} (${RELEASE.url}). Build it instead: receivers/firetv/app/build.sh`);
    fs.mkdirSync(cache, {recursive: true});
    fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  }
  const digest = sha256File(file);
  if (digest !== RELEASE.sha256) {
    fs.rmSync(file, {force: true});
    fail(`Checksum mismatch for the downloaded APK (got ${digest}). Not installing.`);
  }
  console.log(`  APK: release ${RELEASE.version}, SHA-256 verified`);
  return file;
}

// ---------------------------------------------------------------- devices / revoke / secrets
function tvSerial() {
  const host = state.tvAddress ?? fail('No TV. Run `tv` first.');
  const serial = host.includes(':') ? host : `${host}:5555`;
  run('adb', ['connect', serial]);
  return serial;
}

function devices() {
  const out = broadcast(tvSerial(), 'DEVICES');
  if (out.startsWith('error')) fail(out);
  const list = JSON.parse(out);
  if (!list.length) console.log('No glasses are paired.');
  for (const d of list) {
    const seen = new Date(d.lastSeenAt).toISOString().slice(0, 16).replace('T', ' ');
    console.log(`${d.id}  ${d.name.padEnd(20)} last seen ${seen} UTC${d.online ? '  (online)' : ''}`);
  }
}

function revoke() {
  const id = opt('device');
  if (args.includes('--device') && !/^[A-Za-z0-9_-]{8}$/.test(id ?? '')) fail('--device needs an 8-character id (see `devices`).');
  const out = id ? broadcast(tvSerial(), 'REVOKE_DEVICE', ['--es', 'id', id]) : broadcast(tvSerial(), 'REVOKE_DEVICES');
  if (out.startsWith('error')) fail(out);
  console.log(id ? `Device ${id} unpaired.` : 'All glasses unpaired.');
}

function printSecrets() {
  const name = opt('name') ?? state.workerName;
  const token = setupTokenFor(name);
  if (!token) fail(`No setup token stored for "${name}". Run deploy.`);
  if (flag('raw')) return process.stdout.write(token);
  console.log(`Setup token for ${name}: ${token}\n(Only for setting up receivers, e.g. the computer fallback: connector.mjs setup --setup-token …)`);
}

// ---------------------------------------------------------------- pair
async function pair() {
  // The glasses must use the relay the TV receiver is connected to.
  const url = state.tvRelay ?? state.workerUrl ?? fail('No Worker URL. Run `deploy` first.');
  const serial = (state.tvAddress ?? fail('No TV. Run `tv` first.')).includes(':') ? state.tvAddress : `${state.tvAddress}:5555`;
  const deepLink = `fb-viewapp://web_app_deep_link?appName=GestureTV&appUrl=${encodeURIComponent(url)}`;
  let code = '';
  try {
    run('adb', ['connect', serial]);
    code = broadcast(serial, 'PAIRING_CODE');
  } catch {}
  console.log(`\nGlasses app URL:  ${url}`);
  console.log(`Meta deep link:   ${deepLink}`);
  if (flag('qr')) {
    // Optional: renders the deep link with the MIT-licensed qrcode package via npx.
    // stdin must be closed, or the qrcode CLI waits to read input.
    execFileSync('npx', ['--yes', 'qrcode@1.5.4', '-o', path.join(ROOT, 'gesturetv-glasses-qr.png'), deepLink], {stdio: ['ignore', 'inherit', 'inherit']});
    console.log(`QR code:          ${path.join(ROOT, 'gesturetv-glasses-qr.png')}`);
  }
  if (/^\d{8}$/.test(code)) console.log(`Pairing code:     ${code.slice(0, 4)} ${code.slice(4)}   (single use, 2 minutes)`);
  else console.log('Pairing code:     open GestureTV Receiver on the TV → Show pairing code');
  console.log('\nOn the glasses: add the app (Meta AI app → Add a shortcut with the URL, or scan the QR),');
  console.log('open GestureTV → Pair TV → enter the code. Then Direct nav: swipe = move, pinch = select,');
  console.log('pinch + drag left = TV Back, system Back = main menu.');
}

const commands = {check, deploy, tv, pair, devices, revoke, secrets: printSecrets, 'fetch-apk': async () => console.log(await resolveApk())};
if (!commands[cmd]) {
  console.log('usage: node scripts/setup.mjs check | deploy [--name N] [--account-id ID] [--rotate-setup-token]\n'
    + '       | tv --tv IP [--apk F] [--pin P] [--skip-api-pair] | pair [--qr] | devices | revoke [--device ID] | secrets');
  process.exit(cmd ? 1 : 0);
}
const result = await commands[cmd]();
if (cmd === 'check' && result === false) process.exit(1);
