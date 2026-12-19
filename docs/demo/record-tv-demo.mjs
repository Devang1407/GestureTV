// Records docs/media/demo.mp4 and demo.gif with a REAL Fire TV: the real glasses app (glasses/dist)
// is paired to the TV's home on your GestureTV Worker as a temporary device, the TV's screen is
// recorded over ADB (screenrecord) while the app sends gestures, and the two are composited.
// The temporary device is unpaired afterwards. Start with the TV on a screen that shows nothing
// personal (for example Settings, away from Network, My Fire TV and Account).
//
//   (cd glasses && npm run build)
//   GESTURETV_RELAY_URL=https://<your worker> GESTURETV_TV=<tv ip>:5555 node docs/demo/record-tv-demo.mjs
//
// Needs adb (TV authorized) and ffmpeg. STEPS below is the take; every TV command is a focus move,
// opening or closing a menu, so no setting changes.
import {execFileSync, spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const dist = path.join(root, 'glasses/dist');
const out = path.join(root, 'docs/media');
const {chromium} = createRequire(path.join(root, 'glasses/package.json'))('playwright');
const RELAY = (process.env.GESTURETV_RELAY_URL ?? '').replace(/\/$/, '');
const TV = process.env.GESTURETV_TV ?? '';
if (!RELAY || !TV) throw new Error('Set GESTURETV_RELAY_URL (your Worker) and GESTURETV_TV (ip:5555).');
const TYPES = {'.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.txt': 'text/plain'};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const adb = (...a) => execFileSync('adb', ['-s', TV, ...a], {encoding: 'utf8'});
const hook = (action, ...extra) => (adb('shell', 'am', 'broadcast', '-f', '32', '-n', 'dev.gesturetv.receiver/.ProvisionReceiver',
  '-a', `dev.gesturetv.receiver.${action}`, ...extra).match(/data="(.*)"\s*$/s)?.[1] ?? '');
const deviceIds = () => JSON.parse(hook('DEVICES') || '[]').map(d => d.id);

// [gesture caption, what the TV gets, action]. Actions: key name, 'drag', 'back' (system Back).
const STEPS = [
  ['Pinch', 'Opens Direct nav in the app', 'Enter', 1300],
  ['Swipe right', 'TV Right', 'ArrowRight', 900],
  ['Swipe right', 'TV Right', 'ArrowRight', 1000],
  ['Swipe down', 'TV Down', 'ArrowDown', 1000],
  ['Swipe left', 'TV Left', 'ArrowLeft', 900],
  ['Swipe left', 'TV Left', 'ArrowLeft', 900],
  ['Swipe up', 'TV Up', 'ArrowUp', 1100],
  ['Pinch', 'TV Select', 'Enter', 1700],
  ['Swipe down', 'TV Down', 'ArrowDown', 900],
  ['Swipe down', 'TV Down', 'ArrowDown', 1100],
  ['Pinch and drag left', 'TV Back', 'drag', 1700],
  ['System Back', 'Back to the GestureTV menu; nothing sent', 'back', 1400],
];
// Volume is left out of the take: the tested TV changes volume without showing a volume bar.
// The TV picture is cropped below the launcher's top row (other companies' app logos).
const CROP = {y: 125, height: 595};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gesturetv-tvdemo-'));
const before = deviceIds();
let demoDevice = null;
let recorder = null;
const browser = await chromium.launch();
try {
  const context = await browser.newContext({viewport: {width: 1280, height: 720}});
  const page = await context.newPage();
  await page.route(`${RELAY}/**`, route => {
    const {pathname} = new URL(route.request().url());
    if (pathname.startsWith('/v1/')) return route.continue();
    if (pathname === '/__stage') return route.fulfill({contentType: 'text/html', body: fs.readFileSync(path.join(here, 'stage.html'))});
    const rel = pathname.replace(/^\/+/, '');
    const file = path.join(dist, path.extname(rel) ? rel : 'index.html');
    if (!file.startsWith(dist) || !fs.existsSync(file)) return route.fulfill({status: 404, body: ''});
    return route.fulfill({contentType: TYPES[path.extname(file)] ?? 'application/octet-stream', body: fs.readFileSync(file)});
  });
  await page.goto(`${RELAY}/__stage`);
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => { window.setNote('Real glasses app · real relay · real Fire TV'); const tv = document.getElementById('tv'); tv.innerHTML = ''; tv.style.height = '309px'; });
  const app = page.frameLocator('#app');
  const frame = () => page.frames().find(f => f !== page.mainFrame());
  const waitText = async (re, ms = 15000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
      if (re.test(await frame().evaluate(() => document.querySelector('[data-screen]')?.innerText ?? '').catch(() => ''))) return;
    }
    throw new Error(`timed out waiting for ${re}`);
  };

  // Pair behind the title card with a code from the TV; no code is ever on screen in the video.
  await page.evaluate(() => { document.getElementById('app').src = '/'; });
  await waitText(/Direct nav/);
  const code = hook('PAIRING_CODE');
  if (!/^\d{8}$/.test(code)) throw new Error(`No pairing code from the TV: ${code}`);
  await app.getByRole('button', {name: 'Pair TV', exact: true}).focus();
  await page.keyboard.press('Enter');
  await app.locator('[data-screen="pair"] textarea').fill(code);
  await app.getByRole('button', {name: 'Pair'}).focus();
  await page.keyboard.press('Enter');
  await waitText(/Paired · connected/);
  demoDevice = deviceIds().find(id => !before.includes(id)) ?? null;
  await page.evaluate(() => { document.getElementById('app').src = '/'; });
  await waitText(/connected/);
  await app.getByRole('button', {name: 'Direct nav', exact: true}).focus();

  // Start both recordings; their start times align the composite.
  adb('shell', 'rm', '-f', '/sdcard/gesturetv-demo.mp4');
  recorder = spawn('adb', ['-s', TV, 'shell', 'screenrecord', '--size', '1280x720', '--bit-rate', '8000000', '--time-limit', '120', '/sdcard/gesturetv-demo.mp4']);
  const tvStart = Date.now() / 1000;
  await sleep(600);
  const cdp = await context.newCDPSession(page);
  const frames = [];
  cdp.on('Page.screencastFrame', ({data, metadata, sessionId}) => {
    frames.push({data, t: metadata.timestamp});
    cdp.send('Page.screencastFrameAck', {sessionId}).catch(() => {});
  });
  await cdp.send('Page.startScreencast', {format: 'png', everyNthFrame: 1});
  await sleep(2200);
  await page.evaluate(() => window.card('intro', false));
  const liveFrom = Date.now() / 1000;
  await sleep(700);
  for (const [gesture, result, action, wait] of STEPS) {
    await page.evaluate(([g, r]) => window.caption('', g, r), [gesture, result]);
    await sleep(450);
    if (action === 'drag') {
      const [x0, y] = [470, 430];
      await page.mouse.move(x0, y);
      await page.mouse.down();
      for (let i = 1; i <= 12; i++) { await page.mouse.move(x0 - i * 16, y); await sleep(28); }
      await page.mouse.up();
    } else if (action === 'back') {
      await frame().evaluate(() => history.back());
    } else {
      for (const k of action.split(' ')) { await page.keyboard.press(k); await sleep(350); }
    }
    await sleep(wait);
  }
  const liveTo = Date.now() / 1000;
  await page.evaluate(() => window.card('outro', true));
  await sleep(2600);
  await cdp.send('Page.stopScreencast');
  adb('shell', 'kill -2 $(pidof screenrecord)');
  await new Promise(r => recorder.on('close', r));
  recorder = null;
  await sleep(1000);
  adb('pull', '/sdcard/gesturetv-demo.mp4', path.join(tmp, 'tv.mp4'));
  adb('shell', 'rm', '-f', '/sdcard/gesturetv-demo.mp4');

  // ---- encode: stage frames → video, TV recording overlaid into the #tv slot while live
  const dir = path.join(tmp, 'frames');
  fs.mkdirSync(dir);
  const t0 = frames[0].t;
  const list = frames.map((f, i) => {
    const file = path.join(dir, `${String(i).padStart(5, '0')}.png`);
    fs.writeFileSync(file, Buffer.from(f.data, 'base64'));
    const dur = i + 1 < frames.length ? frames[i + 1].t - f.t : 1.5;
    return `file '${file}'\nduration ${Math.max(dur, 0.001).toFixed(3)}`;
  });
  list.push(`file '${path.join(dir, `${String(frames.length - 1).padStart(5, '0')}.png`)}'`);
  fs.writeFileSync(path.join(tmp, 'list.txt'), list.join('\n'));
  const offset = (tvStart - t0).toFixed(3);
  const [a, b] = [(liveFrom - t0).toFixed(2), (liveTo - t0).toFixed(2)];
  const mp4 = path.join(out, 'demo.mp4');
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', path.join(tmp, 'list.txt'),
    '-itsoffset', offset, '-i', path.join(tmp, 'tv.mp4'), '-filter_complex',
    `[0:v]fps=30[s];[1:v]crop=1280:${CROP.height}:0:${CROP.y},scale=664:309,fps=30[t];[s][t]overlay=568:120:enable='between(t,${a},${b})':eof_action=pass,format=yuv420p[v]`,
    '-map', '[v]', '-c:v', 'libx264', '-crf', '20', '-preset', 'slow', '-movflags', '+faststart', mp4]);
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-ss', '2.7', '-i', mp4, '-vf',
    'fps=12,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff:max_colors=160[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle',
    path.join(out, 'demo.gif')]);
  console.log(`${frames.length} stage frames + TV recording → docs/media/demo.mp4, docs/media/demo.gif (review every frame before publishing)`);
} finally {
  if (recorder) { try { adb('shell', 'kill -2 $(pidof screenrecord)'); } catch {} }
  await browser.close();
  if (demoDevice) console.log(`unpair temporary device ${demoDevice}: ${hook('REVOKE_DEVICE', '--es', 'id', demoDevice)}`);
  else console.log('temporary device not identified; check `node scripts/setup.mjs devices`');
  fs.rmSync(tmp, {recursive: true, force: true});
}
