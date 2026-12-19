// Records docs/media/demo.mp4 and docs/media/demo.gif.
//
// The glasses side is the real GestureTV app (glasses/dist), paired through a
// real GestureTV Worker to a throwaway home. The receiver is the computer
// connector with a fake bridge, so no TV is touched; the TV in the video is an
// illustration (stage.html) that changes only when a command arrives.
//
//   (cd glasses && npm ci && npm run build)
//   GESTURETV_RELAY_URL=https://<test worker> GESTURETV_SETUP_TOKEN=<token> node docs/demo/record-demo.mjs
//
// Needs ffmpeg. The throwaway home is deleted afterwards.
import {spawn, execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const dist = path.join(root, 'glasses/dist');
const out = path.join(root, 'docs/media');
const {chromium} = createRequire(path.join(root, 'glasses/package.json'))('playwright');
const RELAY = (process.env.GESTURETV_RELAY_URL ?? '').replace(/\/$/, '');
const TOKEN = process.env.GESTURETV_SETUP_TOKEN ?? '';
if (!RELAY || !TOKEN) throw new Error('Set GESTURETV_RELAY_URL and GESTURETV_SETUP_TOKEN (use a test Worker).');
if (!fs.existsSync(path.join(dist, 'index.html'))) throw new Error('Build the glasses app first (glasses: npm run build).');
const TYPES = {'.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.txt': 'text/plain'};
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---- receiver side: fake bridge + connector on a throwaway home
let page;
const bridge = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', () => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/status') return res.end(JSON.stringify({target: {state: 'connected', model: 'Fire TV'}}));
    const {command} = JSON.parse(body || '{}');
    page?.evaluate(c => window.tvCommand(c), command).catch(() => {});
    res.end(JSON.stringify({ok: true, status: 200, command, latencyMs: 25, mode: 'demo'}));
  });
});
await new Promise(r => bridge.listen(0, '127.0.0.1', r));
const home = await (await fetch(`${RELAY}/v1/homes`, {method: 'POST', headers: {Authorization: `Bearer ${TOKEN}`}})).json();
if (!home.homeId) throw new Error(`Could not create a home: ${JSON.stringify(home)}`);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gesturetv-demo-'));
fs.writeFileSync(path.join(tmp, 'relay.env'), `RELAY_URL=${RELAY}\nRELAY_HOME_ID=${home.homeId}\nRELAY_HOME_SECRET=${home.homeSecret}\n`, {mode: 0o600});
const connector = spawn(process.execPath, [path.join(root, 'receivers/mac-bridge/connector.mjs'), 'run'], {
  env: {...process.env, GESTURETV_RELAY_CONFIG: path.join(tmp, 'relay.env'), GESTURETV_BRIDGE_URL: `http://127.0.0.1:${bridge.address().port}`},
});
let connectorLog = '';
connector.stdout.on('data', d => { connectorLog += d; });
connector.stderr.on('data', d => { connectorLog += d; });
const admin = (method, p = '') => fetch(`${RELAY}/v1/homes/${home.homeId}${p}`, {method, headers: {Authorization: `Bearer ${home.homeSecret}`}});

const browser = await chromium.launch();
try {
  const context = await browser.newContext({viewport: {width: 1280, height: 720}});
  page = await context.newPage();
  // Stage and app are served at the Worker's origin (the relay only accepts it); /v1 goes to the real relay.
  const serveApp = route => {
    const {pathname} = new URL(route.request().url());
    if (pathname.startsWith('/v1/')) return route.continue();
    if (pathname === '/__stage') return route.fulfill({contentType: 'text/html', body: fs.readFileSync(path.join(here, 'stage.html'))});
    const rel = pathname.replace(/^\/+/, '');
    const file = path.join(dist, path.extname(rel) ? rel : 'index.html');
    if (!file.startsWith(dist) || !fs.existsSync(file)) return route.fulfill({status: 404, body: ''});
    return route.fulfill({contentType: TYPES[path.extname(file)] ?? 'application/octet-stream', body: fs.readFileSync(file)});
  };
  await page.route(`${RELAY}/**`, serveApp);
  await page.goto(`${RELAY}/__stage`);
  await page.evaluate(() => document.fonts.ready);
  const app = page.frameLocator('#app');
  const frame = () => page.frames().find(f => f !== page.mainFrame());
  const appText = () => frame().evaluate(() => document.querySelector('[data-screen]')?.innerText ?? '');
  const waitText = async (re, ms = 10000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (re.test(await appText().catch(() => ''))) return;
    throw new Error(`timed out waiting for ${re}`);
  };
  const key = async k => { await page.keyboard.press(k); };

  // Pair behind the intro card (no code is ever on screen in the video).
  await page.evaluate(() => { document.getElementById('app').src = '/'; });
  await waitText(/Direct nav/);
  for (let i = 0; i < 100 && !connectorLog.includes('Connected to relay'); i++) await sleep(100);
  const {code} = await (await admin('POST', '/pairing-codes')).json();
  await app.getByRole('button', {name: 'Pair TV', exact: true}).focus();
  await key('Enter');
  await app.locator('[data-screen="pair"] textarea').waitFor();
  await app.locator('[data-screen="pair"] textarea').fill(code);
  await app.getByRole('button', {name: 'Pair'}).focus();
  await key('Enter');
  await waitText(/Paired · connected/);
  await page.evaluate(() => { document.getElementById('app').src = '/'; }); // fresh counters, main menu
  await waitText(/connected/);
  await app.getByRole('button', {name: 'Direct nav', exact: true}).focus();
  await sleep(500);

  // ---- record
  const cdp = await context.newCDPSession(page);
  const frames = [];
  cdp.on('Page.screencastFrame', ({data, metadata, sessionId}) => {
    frames.push({data, t: metadata.timestamp});
    cdp.send('Page.screencastFrameAck', {sessionId}).catch(() => {});
  });
  await cdp.send('Page.startScreencast', {format: 'png', everyNthFrame: 1});
  const cap = (icon, g, r) => page.evaluate(([a, b, c]) => window.caption(a, b, c), [icon, g, r]);

  await sleep(2200);
  await page.evaluate(() => window.card('intro', false));
  await sleep(900);
  await cap('pinch', 'Pinch', 'Opens Direct nav in the app');
  await sleep(700); await key('Enter'); await sleep(1300);
  await cap('swipe', 'Swipe right', 'TV Right');
  await key('ArrowRight'); await sleep(750); await key('ArrowRight'); await sleep(1000);
  await cap('swipe', 'Swipe down', 'TV Down');
  await key('ArrowDown'); await sleep(1100);
  await cap('pinch', 'Pinch', 'TV Select');
  await key('Enter'); await sleep(1700);
  await cap('back', 'System Back', 'Back to the GestureTV menu; nothing sent');
  await sleep(500); await frame().evaluate(() => history.back()); await sleep(1100);
  await cap('swipe', 'Swipe right, pinch', 'Opens TV controls in the app');
  await key('ArrowRight'); await sleep(600); await key('Enter'); await sleep(1100);
  await cap('pinch', 'Pinch on Volume up', 'TV Volume up');
  await key('Enter'); await sleep(500); await key('Enter'); await sleep(1000);
  await cap('swipe', 'Swipe down twice', 'Focus moves to Play/Pause');
  await key('ArrowDown'); await sleep(350); await key('ArrowDown'); await sleep(600);
  await cap('pinch', 'Pinch on Play/Pause', 'TV Play/Pause');
  await key('Enter'); await sleep(1500);
  await cap('back', 'System Back', 'Back to the GestureTV menu; nothing sent');
  await frame().evaluate(() => history.back()); await sleep(900);
  await cap('swipe', 'Swipe left, pinch', 'Opens Direct nav in the app');
  await key('ArrowLeft'); await sleep(500); await key('Enter'); await sleep(1100);
  await cap('drag', 'Pinch and drag left', 'TV Back');
  await sleep(500);
  const [x0, y] = [470, 430];
  await page.mouse.move(x0, y);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) {
    await page.mouse.move(x0 - i * 16, y);
    await page.evaluate(([x, yy, w]) => window.dragTrail(x, yy, w, true), [x0 - i * 16, y - 3, i * 16]);
    await sleep(28);
  }
  await page.mouse.up();
  await page.evaluate(() => window.dragTrail(0, 0, 0, false));
  await sleep(1400);
  await cap('swipe', 'Swipe left', 'TV Left');
  await key('ArrowLeft'); await sleep(1400);
  await page.evaluate(() => window.card('outro', true));
  await sleep(2600);
  await cdp.send('Page.stopScreencast');

  // A true-size crop of the real glasses screen for the banner and social preview.
  const crisp = await browser.newContext({viewport: {width: 600, height: 600}, deviceScaleFactor: 2, storageState: await context.storageState()});
  await crisp.route(`${RELAY}/**`, serveApp);
  const shot = await crisp.newPage();
  await shot.goto(`${RELAY}/direct`);
  for (let i = 0; i < 100 && !/connected|Direct nav/.test(await shot.innerText('body').catch(() => '')); i++) await sleep(100);
  await sleep(800);
  await shot.keyboard.press('ArrowRight');
  await shot.waitForFunction(() => /Right · \d+ ms/.test(document.body.innerText), null, {timeout: 10000});
  await sleep(300);
  fs.mkdirSync(out, {recursive: true});
  await shot.screenshot({path: path.join(out, 'glasses-direct.png')});
  await crisp.close();

  // ---- encode
  const dir = path.join(tmp, 'frames');
  fs.mkdirSync(dir);
  const list = frames.map((f, i) => {
    const file = path.join(dir, `${String(i).padStart(5, '0')}.png`);
    fs.writeFileSync(file, Buffer.from(f.data, 'base64'));
    const dur = i + 1 < frames.length ? frames[i + 1].t - f.t : 1.5;
    return `file '${file}'\nduration ${Math.max(dur, 0.001).toFixed(3)}`;
  });
  list.push(`file '${path.join(dir, `${String(frames.length - 1).padStart(5, '0')}.png`)}'`);
  fs.writeFileSync(path.join(tmp, 'list.txt'), list.join('\n'));
  fs.mkdirSync(out, {recursive: true});
  const mp4 = path.join(out, 'demo.mp4');
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', path.join(tmp, 'list.txt'),
    '-vf', 'fps=30,format=yuv420p', '-c:v', 'libx264', '-crf', '20', '-preset', 'slow', '-movflags', '+faststart', mp4]);
  // The README GIF skips the title card (the README banner already shows it).
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-ss', '2.7', '-i', mp4, '-vf',
    'fps=12,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff:max_colors=160[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle',
    path.join(out, 'demo.gif')]);
  console.log(`${frames.length} frames → docs/media/demo.mp4, docs/media/demo.gif`);
} finally {
  await browser.close();
  connector.kill();
  bridge.close();
  await admin('DELETE').catch(() => {});
  fs.rmSync(tmp, {recursive: true, force: true});
}
