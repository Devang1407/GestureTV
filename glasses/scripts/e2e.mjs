// Feature tests for the glasses app (run after `npm run build`).
// Serves dist/ on loopback, drives it in Chromium at 600x600, and checks the
// Direct Navigation mapping, duplicate handling, Back/Escape focus restoration,
// focus-loss pausing, the TV controls screen, and that nothing is sent over the
// network. Screenshots go to .wearables-test/e2e-*.png.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {chromium} from 'playwright';
import {spawn} from 'node:child_process';
import os from 'node:os';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(appDir, 'dist');
const shots = path.join(appDir, '.wearables-test');
fs.mkdirSync(shots, {recursive: true});

const TYPES = {'.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.txt': 'text/plain'};
const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '') || 'index.html';
  let file = path.join(dist, rel);
  // App routes (/direct, /controls, /pair) fall back to index.html, like the Vercel rewrite.
  if (!path.extname(rel)) file = path.join(dist, 'index.html');
  if (!file.startsWith(dist) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, {'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream'});
  fs.createReadStream(file).pipe(res);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

const results = [];
async function step(name, fn) {
  try {
    await fn();
    results.push(['PASS', name]);
  } catch (err) {
    results.push(['FAIL', name, err.message.split('\n')[0]]);
  }
}

const browser = await chromium.launch();
const page = await browser.newPage({viewport: {width: 600, height: 600}});
const offOrigin = [];
page.on('request', r => { if (!r.url().startsWith(origin) && !r.url().startsWith('data:')) offOrigin.push(r.url()); });
const errors = [];
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => { if (m.type() === 'error') errors.push(`${m.text()} ${m.location()?.url ?? ''}`); });

const screen = () => page.locator('[data-screen]').first().getAttribute('data-screen');
const text = () => page.locator('[data-screen]').first().innerText();
const active = () => page.evaluate(() => {
  const el = document.activeElement;
  return el ? (el.getAttribute('aria-label') ?? el.textContent ?? '').trim() : '';
});
// Page transitions keep the previous page in the DOM briefly: wait until one remains.
const settleOn = async pg => {
  await pg.waitForFunction(() => document.querySelectorAll('[data-screen]').length === 1, null, {timeout: 3000}).catch(() => {});
  await pg.waitForTimeout(120);
};
const settle = () => settleOn(page);
const key = async k => { await page.keyboard.press(k); await page.waitForTimeout(k === 'Enter' ? 320 : 80); };
const button = name => page.getByRole('button', {name, exact: true});

await page.goto(origin);
await settle();

await step('starts on the remote screen with mock TV status', async () => {
  assert.equal(await screen(), 'remote');
  assert.match(await text(), /Mock TV · not paired/);
  await page.screenshot({path: path.join(shots, 'e2e-remote.png')});
});

await step('outside Direct Navigation, arrows move focus natively and are only observed', async () => {
  await button('Direct nav').focus();
  await key('ArrowRight');
  assert.equal(await active(), 'TV controls');
  await key('ArrowLeft');
  assert.equal(await active(), 'Direct nav');
  assert.match(await text(), /keydown ArrowLeft/);
  assert.match(await text(), /0 sent/);
});

await step('Enter on "Direct nav" opens Direct Navigation and focuses the capture surface', async () => {
  await key('Enter');
  await settle();
  assert.equal(await screen(), 'direct');
  assert.match(await active(), /^Direct navigation/);
});

await step('arrows and Enter map to Up/Down/Left/Right/Select without moving focus', async () => {
  const seen = [];
  for (const [k, label] of [['ArrowUp', 'Up'], ['ArrowDown', 'Down'], ['ArrowLeft', 'Left'], ['ArrowRight', 'Right'], ['Enter', 'Select']]) {
    await key(k);
    assert.match(await text(), new RegExp(`${label} \\(simulated\\)`), k);
    assert.match(await active(), /^Direct navigation/, `${k} moved focus`);
    seen.push(label);
  }
  assert.equal(await screen(), 'direct', 'Enter must not activate anything else');
  assert.match(await text(), /5 sent · 0 dropped/);
});

await step('the direct screen fits: nothing scrolled, under the header, or past the bottom', async () => {
  await page.screenshot({path: path.join(shots, 'e2e-direct.png')});
  const layout = await page.evaluate(() => {
    const root = document.querySelector('[data-screen="direct"]');
    const texts = [...root.querySelectorAll('p')].map(p => p.getBoundingClientRect());
    const scrolled = [...root.querySelectorAll('*')].reduce((m, el) => Math.max(m, el.scrollTop), 0);
    return {top: Math.min(...texts.map(r => r.top)), bottom: Math.max(...texts.map(r => r.bottom)), scrolled};
  });
  assert.equal(layout.scrolled, 0, `scrolled ${layout.scrolled}px`);
  assert.ok(layout.top >= 70, `text starts at ${layout.top}px, under the header`);
  assert.ok(layout.bottom <= 600, `text ends at ${layout.bottom}px, past the display`);
});

await step('key auto-repeat is dropped, not sent', async () => {
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowLeft', repeat: true, bubbles: true, cancelable: true})));
  await settle();
  assert.match(await text(), /Left dropped \(key repeat\)/);
  assert.match(await text(), /5 sent · 1 dropped/);
});

await step('an identical command inside its repeat guard is dropped as a duplicate', async () => {
  await page.waitForTimeout(200);
  await page.evaluate(() => {
    for (let i = 0; i < 2; i++) {
      window.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowRight', bubbles: true, cancelable: true}));
      window.dispatchEvent(new KeyboardEvent('keyup', {key: 'ArrowRight', bubbles: true, cancelable: true}));
    }
  });
  await settle();
  assert.match(await text(), /6 sent · 2 dropped/);
  await page.waitForTimeout(150);
  await key('ArrowRight');
  assert.match(await text(), /7 sent · 2 dropped/, 'deliberate repeat after the guard must be sent');
});

await step('unmapped keys (e.g. AudioVolumeUp) are logged but never sent', async () => {
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', {key: 'AudioVolumeUp', bubbles: true})));
  await settle();
  assert.match(await text(), /keydown AudioVolumeUp/); // last gesture
  assert.match(await text(), /7 sent/);
});

await step('losing page focus pauses capture; arrows are not sent until focus returns', async () => {
  await page.evaluate(() => {
    window.__realHasFocus = document.hasFocus.bind(document);
    document.hasFocus = () => false;
    window.dispatchEvent(new Event('blur'));
  });
  await settle();
  assert.match(await text(), /Paused until this page has focus/);
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowUp', bubbles: true, cancelable: true})));
  await settle();
  assert.match(await text(), /7 sent/);
  await page.evaluate(() => {
    document.hasFocus = window.__realHasFocus;
    window.dispatchEvent(new Event('focus'));
  });
  await settle();
  assert.doesNotMatch(await text(), /Paused/);
});

await step('system Back (history.back) exits Direct Navigation and restores focus to "Direct nav"', async () => {
  await page.evaluate(() => history.back());
  await settle();
  assert.equal(await screen(), 'remote');
  assert.equal(await active(), 'Direct nav');
  await key('ArrowDown');
  assert.equal(await screen(), 'remote', 'arrows no longer captured');
});

await step('desktop Escape exits Direct Navigation the same way', async () => {
  await button('Direct nav').focus();
  await key('Enter');
  await settle();
  assert.equal(await screen(), 'direct');
  await key('Escape');
  await settle();
  assert.equal(await screen(), 'remote');
  assert.equal(await active(), 'Direct nav');
});

await step('TV controls: all 5 rows are on screen and send simulated commands once per press', async () => {
  await button('TV controls').focus();
  await key('Enter');
  await settle();
  assert.equal(await screen(), 'controls');
  const rows = await page.evaluate(() => [...document.querySelectorAll('[data-screen="controls"] [role="button"], [data-screen="controls"] button')]
    .map(el => ({name: (el.getAttribute('aria-label') ?? el.textContent).trim(), bottom: el.getBoundingClientRect().bottom})));
  assert.equal(rows.length, 5, JSON.stringify(rows.map(r => r.name)));
  await page.screenshot({path: path.join(shots, 'e2e-controls.png')});
  // A scrolling list: every row must be fully visible once D-pad focus reaches it.
  const items = page.locator('[data-screen="controls"] [role="button"], [data-screen="controls"] button');
  await items.first().focus();
  for (let i = 0; i < 5; i++) {
    if (i > 0) await key('ArrowDown');
    await page.waitForTimeout(250);
    const box = await page.evaluate(() => {
      const r = document.activeElement.getBoundingClientRect();
      return {name: document.activeElement.getAttribute('aria-label') ?? document.activeElement.textContent, top: r.top, bottom: r.bottom};
    });
    assert.ok(box.top >= -1 && box.bottom <= 601, `focused row ${i} out of view: ${JSON.stringify(box)}`);
  }
  await page.screenshot({path: path.join(shots, 'e2e-controls-last.png')});
  for (let i = 0; i < 4; i++) await key('ArrowUp');
  await page.waitForTimeout(250);
  await key('Enter');
  assert.match(await text(), /Volume up[\s\S]*1 sent · simulated/);
  await key('ArrowDown');
  await key('Enter');
  assert.match(await text(), /Volume down[\s\S]*1 sent · simulated/);
});

await step('Back from TV controls restores focus to "TV controls"', async () => {
  await page.evaluate(() => history.back());
  await settle();
  assert.equal(await screen(), 'remote');
  assert.equal(await active(), 'TV controls');
});

// The UI Toolkit's App loads Noto Sans from Google Fonts (after trying a local
// copy). Anything else off-origin, and anything at all to the bridge, fails.
await step('history: each screen is a real history entry with its own URL', async () => {
  const fresh = await browser.newPage({viewport: {width: 600, height: 600}});
  await fresh.goto('about:blank');
  await fresh.goto(origin);
  await settleOn(fresh);
  const base = await fresh.evaluate(() => history.length);
  await fresh.getByRole('button', {name: 'Direct nav', exact: true}).focus();
  await fresh.keyboard.press('Enter');
  await settleOn(fresh);
  const after = {path: new URL(fresh.url()).pathname, length: await fresh.evaluate(() => history.length)};
  assert.deepEqual(after, {path: '/direct', length: base + 1}, JSON.stringify({base, after}));
  await fresh.evaluate(() => history.back());
  await settleOn(fresh);
  assert.equal(new URL(fresh.url()).pathname, '/');
  await fresh.close();
});

for (const [name, path_] of [['Direct nav', '/direct'], ['TV controls', '/controls'], ['Pair TV', '/pair']]) {
  await step(`history: Back from ${name} returns to the main menu with focus on "${name}"`, async () => {
    await button(name).focus();
    await key('Enter');
    await settle();
    assert.equal(new URL(page.url()).pathname, path_);
    await page.evaluate(() => history.back()); // what the glasses' Back gesture does
    await settle();
    assert.equal(await screen(), 'remote');
    assert.equal(new URL(page.url()).pathname, '/');
    assert.equal(await active(), name);
    await key('ArrowRight'); // directional focus still works after returning
    assert.notEqual(await active(), '');
  });
}

await step('history: Back on the main menu leaves GestureTV (no extra entry traps it)', async () => {
  const p2 = await browser.newPage({viewport: {width: 600, height: 600}});
  await p2.goto('about:blank');
  await p2.goto(origin);
  await p2.waitForTimeout(300);
  await p2.evaluate(() => history.back());
  await p2.waitForTimeout(500);
  assert.equal(p2.url(), 'about:blank');
  await p2.close();
});

await step('history: a reload on /direct reopens Direct nav; Back still reaches the main menu', async () => {
  const p3 = await browser.newPage({viewport: {width: 600, height: 600}});
  await p3.goto(`${origin}/direct`);
  await p3.waitForTimeout(400);
  assert.equal(await p3.locator('[data-screen]').first().getAttribute('data-screen'), 'direct');
  await p3.keyboard.press('Escape'); // desktop stand-in for Back at the first entry
  await p3.waitForTimeout(400);
  assert.equal(new URL(p3.url()).pathname, '/');
  await p3.close();
});

// ---- Pinch-and-drag in Direct Nav. Playwright's mouse produces
// real pointer events; Enter stands in for the pinch's key event.
const dp = await browser.newPage({viewport: {width: 600, height: 600}});
const dText = () => dp.locator('[data-screen]').first().innerText();
const counts = async () => {
  const m = /(\d+) sent · (\d+) dropped/.exec(await dText());
  return m ? {sent: Number(m[1]), dropped: Number(m[2])} : null;
};
const pause = () => dp.waitForTimeout(700);
const drag = async (x0, x1, {cancel = false} = {}) => {
  await dp.mouse.move(x0, 300);
  await dp.mouse.down();
  await dp.mouse.move((x0 + x1) / 2, 302, {steps: 4});
  await dp.mouse.move(x1, 303, {steps: 4});
  if (cancel) {
    await dp.evaluate(() => window.dispatchEvent(new PointerEvent('pointercancel', {pointerId: 1, bubbles: true})));
  }
  await dp.mouse.up();
  await pause();
};
const tap = async () => { await dp.mouse.move(300, 300); await dp.mouse.down(); await dp.mouse.up(); await pause(); };

await step('drag: the app opts into wearable drag (body touch-action none)', async () => {
  await dp.goto(`${origin}/`);
  await settleOn(dp);
  assert.equal(await dp.evaluate(() => getComputedStyle(document.body).touchAction), 'none');
  await dp.getByRole('button', {name: 'Direct nav', exact: true}).focus();
  await dp.keyboard.press('Enter');
  await settleOn(dp);
  assert.match(await dp.locator('body').innerText(), /Drag mode/);
});

await step('drag page: pinch + drag left sends exactly one TV Back and stays in Direct Nav', async () => {
  const before = await counts();
  await drag(420, 260);
  assert.match(await dText(), /TV Back \(simulated\)/);
  assert.equal((await counts()).sent, before.sent + 1);
  assert.equal(new URL(dp.url()).pathname, '/direct');
});

await step('drag page: dragging right, or too short a drag left, sends nothing', async () => {
  const before = await counts();
  await drag(260, 420);
  await drag(400, 340);
  assert.equal((await counts()).sent, before.sent);
  assert.match(await dText(), /\(ignored\)/);
});

await step('drag page: a cancelled drag sends nothing', async () => {
  const before = await counts();
  await drag(420, 240, {cancel: true});
  assert.equal((await counts()).sent, before.sent);
  assert.match(await dText(), /gesture cancelled|pointercancel/);
});

await step('drag page: a plain pinch sends exactly one Select (as Enter, as a tap, or both)', async () => {
  let c = await counts();
  await dp.keyboard.press('Enter');
  await pause();
  assert.equal((await counts()).sent, c.sent + 1, 'Enter alone');
  assert.match(await dText(), /Select \(simulated\)/);
  c = await counts();
  await tap();
  assert.equal((await counts()).sent, c.sent + 1, 'tap alone');
  c = await counts();
  await dp.keyboard.press('Enter');
  await dp.mouse.move(300, 300);
  await dp.mouse.down();
  await dp.mouse.up();
  await pause();
  assert.equal((await counts()).sent, c.sent + 1, 'Enter + tap counted once');
});

await step('drag page: Enter during a drag never triggers Select; only TV Back is sent', async () => {
  const c = await counts();
  await dp.mouse.move(420, 300);
  await dp.mouse.down();
  await dp.keyboard.press('Enter');
  await dp.mouse.move(250, 302, {steps: 6});
  await dp.mouse.up();
  await dp.keyboard.press('Enter'); // a trailing Enter from the same pinch
  await pause();
  assert.equal((await counts()).sent, c.sent + 1);
  assert.match(await dText(), /TV Back \(simulated\)/);
  assert.doesNotMatch(await dText(), /Select \(simulated\)/);
});

await step('drag page: swipes (arrows) still work and native Back still returns to the main menu', async () => {
  await dp.keyboard.press('ArrowLeft');
  await dp.waitForTimeout(150);
  assert.match(await dText(), /Left \(simulated\)/);
  await dp.evaluate(() => history.back());
  await settleOn(dp);
  assert.equal(new URL(dp.url()).pathname, '/');
});

const centerOf = async name => {
  const b = await dp.getByRole('button', {name, exact: true}).boundingBox();
  return {x: b.x + b.width / 2, y: b.y + b.height / 2};
};

await step('drag page menu: Enter on focused "Pair TV" plus a stray pointer click elsewhere opens Pair TV once', async () => {
  const reset = await centerOf('Reset');
  const before = await counts();
  await dp.getByRole('button', {name: 'Pair TV', exact: true}).focus();
  await dp.keyboard.press('Enter');
  await dp.mouse.click(reset.x, reset.y); // pointer copy of the same pinch, at another control
  await settleOn(dp);
  await dp.waitForTimeout(300);
  assert.equal(new URL(dp.url()).pathname, '/pair');
  assert.match(await dp.locator('body').innerText(), /Pair TV/);
  await dp.evaluate(() => history.back());
  await settleOn(dp);
  assert.equal(new URL(dp.url()).pathname, '/');
  assert.deepEqual(await counts(), before, 'Reset must not have fired');
});

await step('drag page menu: a pinch that arrives only as a pointer tap activates the focused button', async () => {
  const direct = await centerOf('Direct nav');
  await dp.getByRole('button', {name: 'Pair TV', exact: true}).focus();
  await dp.mouse.click(direct.x, direct.y); // tap position is over a different button
  await dp.waitForTimeout(400);
  await settleOn(dp);
  assert.equal(new URL(dp.url()).pathname, '/pair', 'focused Pair TV, not the button under the pointer');
  await dp.evaluate(() => history.back());
  await settleOn(dp);
  assert.equal(await dp.evaluate(() => (document.activeElement?.textContent ?? '').trim()), 'Pair TV');
  await dp.close();
});

const TOOLKIT_FONT_HOSTS = ['https://fonts.googleapis.com/', 'https://fonts.gstatic.com/'];

await step('unpaired: no network requests except the Toolkit font (no relay, no bridge)', async () => {
  const unexpected = offOrigin.filter(u => !TOOLKIT_FONT_HOSTS.some(h => u.startsWith(h)));
  assert.deepEqual(unexpected, [], unexpected.join(', '));
});

await step('unpaired: no console or page errors', async () => {
  assert.deepEqual(errors, [], errors.join(' | '));
});

// ---- Relay: real relay + real connector, but a throwaway home and a FAKE
// bridge, so these tests never move a TV. The page is served under the
// production origin (Playwright routing) because the relay only accepts it.
// Set GESTURETV_RELAY_URL to a deployed GestureTV Worker to run these steps.
const RELAY = (process.env.GESTURETV_RELAY_URL ?? '').replace(/\/$/, '');
const PROD = RELAY; // the Worker serves the app and the relay from one origin
if (!RELAY) console.log('(relay steps skipped: GESTURETV_RELAY_URL not set)');
if (RELAY) {
const bridgeCalls = [];
const fakeBridge = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', () => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/status') return res.end(JSON.stringify({target: {state: 'connected', model: 'E2E-FAKE-TV'}}));
    if (req.url === '/api/command' && req.method === 'POST') {
      const cmd = JSON.parse(body);
      bridgeCalls.push(cmd);
      return res.end(JSON.stringify({ok: true, status: 200, command: cmd.command, latencyMs: 5, mode: 'fake'}));
    }
    res.statusCode = 404;
    res.end('{}');
  });
});
await new Promise(r => fakeBridge.listen(0, '127.0.0.1', r));
const home = await (await fetch(`${RELAY}/v1/homes`, {method: 'POST', headers: {'Content-Type': 'application/json', Authorization: `Bearer ${process.env.GESTURETV_SETUP_TOKEN ?? ''}`}, body: '{}'})).json();
const tmpConfig = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gesturetv-e2e-')), 'relay.env');
fs.writeFileSync(tmpConfig, `RELAY_URL=${RELAY}\nRELAY_HOME_ID=${home.homeId}\nRELAY_HOME_SECRET=${home.homeSecret}\n`, {mode: 0o600});
const connectorPath = path.join(appDir, '..', 'receivers', 'mac-bridge', 'connector.mjs');
const connectorEnv = {...process.env, GESTURETV_RELAY_CONFIG: tmpConfig, GESTURETV_BRIDGE_URL: `http://127.0.0.1:${fakeBridge.address().port}`};
const startConnector = async () => {
  const c = spawn(process.execPath, [connectorPath, 'run'], {env: connectorEnv});
  let out = '';
  c.stdout.on('data', d => { out += d; });
  c.stderr.on('data', d => { out += d; });
  for (let i = 0; i < 100 && !out.includes('Connected to relay'); i++) await new Promise(r => setTimeout(r, 100));
  return c;
};
const admin = p => fetch(`${RELAY}/v1/homes/${home.homeId}/${p}`, {method: 'POST', headers: {Authorization: `Bearer ${home.homeSecret}`, 'Content-Type': 'application/json'}, body: '{}'});
let connector = await startConnector();

const prod = await browser.newPage({viewport: {width: 600, height: 600}});
const prodErrors = [];
prod.on('pageerror', e => prodErrors.push(e.message));
const prodHosts = new Set();
prod.on('request', r => prodHosts.add(new URL(r.url()).host));
prod.on('websocket', ws => prodHosts.add(new URL(ws.url()).host));
// GESTURETV_E2E_DEPLOYED=1 tests the deployed app itself (including its CSP
// headers) instead of the local build.
const useDeployed = Boolean(process.env.GESTURETV_E2E_DEPLOYED);
prod.on('console', m => { if (m.type() === 'error') prodErrors.push(m.text()); });
await prod.route(`${PROD}/**`, async route => {
  if (useDeployed || new URL(route.request().url()).pathname.startsWith('/v1/')) return route.continue();
  const rel = new URL(route.request().url()).pathname.replace(/^\/+/, '') || 'index.html';
  const file = path.join(dist, path.extname(rel) ? rel : 'index.html');
  if (!file.startsWith(dist) || !fs.existsSync(file)) return route.fulfill({status: 404, body: ''});
  return route.fulfill({status: 200, contentType: TYPES[path.extname(file)] ?? 'application/octet-stream', body: fs.readFileSync(file)});
});
const pText = () => prod.locator('[data-screen]').first().innerText();
const pScreen = () => prod.locator('[data-screen]').first().getAttribute('data-screen');
const pActive = () => prod.evaluate(() => (document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent ?? '').trim());
const pKey = async k => { await prod.keyboard.press(k); await prod.waitForTimeout(80); };
const pSettle = () => settleOn(prod);
const pWait = (re, ms = 8000) => prod.waitForFunction(r => new RegExp(r).test(document.querySelector('[data-screen]')?.innerText ?? ''), re.source, {timeout: ms});

await step('relay: unpaired app on the production origin stays in mock mode', async () => {
  await prod.goto(PROD);
  await prod.waitForTimeout(300);
  assert.match(await pText(), /Mock TV · not paired/);
});

await step('relay: pair with the 8-digit code (dictation-style spacing) → connected, TV name shown', async () => {
  const {code} = await (await admin('pairing-codes')).json();
  await prod.getByRole('button', {name: 'Pair TV', exact: true}).focus();
  await pKey('Enter');
  await pSettle();
  assert.equal(await pScreen(), 'pair');
  await prod.locator('[data-screen="pair"] textarea').fill(`${code.slice(0, 2)} ${code.slice(2, 4)} ${code.slice(4, 6)} ${code.slice(6)}`);
  await prod.getByRole('button', {name: 'Pair'}).focus(); // glasses: D-pad to the send button, then pinch
  await prod.keyboard.press('Enter');
  await pWait(/Paired\. Use Direct nav/);
  await pWait(/Paired · connected/);
  assert.match(await pText(), /E2E-FAKE-TV/);
  await prod.screenshot({path: path.join(shots, 'e2e-pair.png')});
});

await step('relay: Back returns to the main screen showing "Fire TV · connected"', async () => {
  await prod.evaluate(() => history.back());
  await pSettle();
  assert.equal(await pScreen(), 'remote');
  assert.equal(await pActive(), 'Pair TV');
  assert.match(await pText(), /Fire TV · connected/);
  await prod.screenshot({path: path.join(shots, 'e2e-remote-connected.png')});
});

await step('relay: Direct nav gestures reach the bridge exactly once, with round-trip time shown', async () => {
  await prod.getByRole('button', {name: 'Direct nav', exact: true}).focus();
  await pKey('Enter');
  await pSettle();
  const before = bridgeCalls.length;
  await pKey('ArrowLeft');
  await pWait(/Left · \d+ ms/);
  await prod.waitForTimeout(200);
  await pKey('Enter');
  await pWait(/Select · \d+ ms/);
  await prod.waitForTimeout(200);
  const sent = bridgeCalls.slice(before);
  assert.deepEqual(sent.map(c => c.command), ['left', 'select']);
  assert.ok(sent.every(c => c.source === 'glasses' && /^[A-Za-z0-9-]{8,64}$/.test(c.requestId)));
  assert.match(await pText(), /2 sent · 0 dropped/);
  await prod.screenshot({path: path.join(shots, 'e2e-direct-connected.png')});
  await prod.evaluate(() => history.back());
  await pSettle();
});

await step('relay: TV controls rows send real commands (no "simulated" label)', async () => {
  await prod.getByRole('button', {name: 'TV controls', exact: true}).focus();
  await pKey('Enter');
  await pSettle();
  assert.doesNotMatch(await pText(), /simulated/);
  const before = bridgeCalls.length;
  await prod.locator('[data-screen="controls"] [role="button"], [data-screen="controls"] button').first().focus();
  await pKey('Enter');
  await pWait(/Volume up\s+1 sent/);
  assert.deepEqual(bridgeCalls.slice(before).map(c => c.command), ['volume_up']);
  await prod.evaluate(() => history.back());
  await pSettle();
});

await step('relay: Mac offline is shown and commands are not sent (never queued or simulated)', async () => {
  connector.kill();
  await pWait(/Fire TV · Mac offline/);
  await prod.getByRole('button', {name: 'Direct nav', exact: true}).focus();
  await pKey('Enter');
  await pSettle();
  const before = bridgeCalls.length;
  await pKey('ArrowRight');
  await pWait(/Right not sent · Mac offline/);
  connector = await startConnector();
  await prod.waitForTimeout(1500);
  assert.equal(bridgeCalls.length, before, 'a command was delivered after the Mac came back (queued)');
  await prod.evaluate(() => history.back());
  await pSettle();
  await pWait(/Fire TV · connected/);
});

await step('relay: unpairing from the Mac (revoke) returns the glasses to mock mode and forgets the token', async () => {
  assert.equal((await admin('revoke-devices')).status, 200);
  await pWait(/Mock TV · not paired/);
  assert.equal(await prod.evaluate(() => localStorage.getItem('gesturetv.relay')), null);
  await prod.reload();
  await prod.waitForTimeout(500);
  assert.match(await pText(), /Mock TV · not paired/);
});

await step('relay: hosts contacted are only the app, the relay and the Toolkit font; no page/console errors (incl. CSP)', async () => {
  const allowed = new Set([new URL(PROD).host, 'fonts.googleapis.com', 'fonts.gstatic.com']);
  assert.deepEqual([...prodHosts].filter(h => !allowed.has(h)), []);
  assert.deepEqual(prodErrors, []);
});

await step('relay: a fresh install pairs and pinch-drag-left sends a real TV Back', async () => {
  const dragPage = await browser.newPage({viewport: {width: 600, height: 600}});
  const dragErrors = [];
  dragPage.on('console', m => { if (m.type() === 'error') dragErrors.push(m.text()); });
  await dragPage.route(`${PROD}/**`, async route => {
    if (useDeployed || new URL(route.request().url()).pathname.startsWith('/v1/')) return route.continue();
    const rel = new URL(route.request().url()).pathname.replace(/^\/+/, '') || 'index.html';
    const file = path.join(dist, path.extname(rel) ? rel : 'index.html');
    if (!file.startsWith(dist) || !fs.existsSync(file)) return route.fulfill({status: 404, body: ''});
    return route.fulfill({status: 200, contentType: TYPES[path.extname(file)] ?? 'application/octet-stream', body: fs.readFileSync(file)});
  });
  await dragPage.goto(`${PROD}/`);
  await settleOn(dragPage);
  await dragPage.evaluate(() => localStorage.removeItem('gesturetv.relay')); // like a fresh shortcut
  await dragPage.reload();
  await settleOn(dragPage);
  const {code} = await (await admin('pairing-codes')).json();
  await dragPage.getByRole('button', {name: 'Pair TV', exact: true}).focus();
  await dragPage.keyboard.press('Enter');
  await settleOn(dragPage);
  assert.equal(new URL(dragPage.url()).pathname, '/pair');
  await dragPage.locator('[data-screen="pair"] textarea').fill(code);
  await dragPage.getByRole('button', {name: 'Pair'}).focus();
  await dragPage.keyboard.press('Enter');
  await dragPage.waitForFunction(() => /Paired · connected/.test(document.body.innerText), null, {timeout: 10000});
  await dragPage.evaluate(() => history.back());
  await settleOn(dragPage);
  await dragPage.getByRole('button', {name: 'Direct nav', exact: true}).focus();
  await dragPage.keyboard.press('Enter');
  await settleOn(dragPage);
  const before = bridgeCalls.length;
  await dragPage.mouse.move(420, 300);
  await dragPage.mouse.down();
  await dragPage.mouse.move(250, 303, {steps: 8});
  await dragPage.mouse.up();
  await dragPage.waitForFunction(() => /TV Back · \d+ ms/.test(document.body.innerText), null, {timeout: 8000});
  assert.deepEqual(bridgeCalls.slice(before).map(c => c.command), ['back']);
  assert.deepEqual(dragErrors, [], dragErrors.join(' | '));
  await dragPage.close();
});

connector.kill();
fakeBridge.close();
await prod.close();

}

await step('command names and repeat guards match the Phase 1 bridge allowlist', async () => {
  const bridge = await import(pathToFileURL(path.join(appDir, '..', 'src', 'commands.js')).href);
  const src = fs.readFileSync(path.join(appDir, 'src', 'commands.ts'), 'utf8');
  const glasses = Object.fromEntries([...src.matchAll(/^\s+(\w+): \{label: '[^']*', repeatGuardMs: (\d+)\}/gm)].map(m => [m[1], Number(m[2])]));
  const expected = Object.fromEntries(Object.entries(bridge.COMMANDS).map(([k, v]) => [k, v.repeatGuardMs]));
  assert.deepEqual(glasses, expected);
});

await browser.close();
server.close();

for (const [status, name, why] of results) console.log(`${status}  ${name}${why ? `\n      ${why}` : ''}`);
const failed = results.filter(r => r[0] === 'FAIL').length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
