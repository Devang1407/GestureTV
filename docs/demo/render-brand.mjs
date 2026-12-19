// Renders the README banner (light and dark), the gesture board and the social preview
// (GitHub Settings → Social preview) from brand.html. They use docs/media/glasses-direct.png,
// a true-size crop of the real glasses app made by record-demo.mjs, so run that first.
//   node docs/demo/render-brand.mjs
import {createRequire} from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const media = path.join(root, 'docs/media');
const {chromium} = createRequire(path.join(root, 'glasses/package.json'))('playwright');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gesturetv-brand-'));
fs.copyFileSync(path.join(here, 'brand.html'), path.join(tmp, 'brand.html'));
fs.copyFileSync(path.join(media, 'glasses-direct.png'), path.join(tmp, 'glasses-direct.png'));

const jobs = [
  ['banner', 1280, 400, 2, 'banner-light.png'],
  ['banner-dark', 1280, 400, 2, 'banner-dark.png'],
  ['board', 1280, 900, 2, 'gestures.png'],
  ['social', 1280, 640, 1, 'social-preview.png'],
];
const browser = await chromium.launch();
try {
  for (const [mode, width, height, scale, file] of jobs) {
    const page = await browser.newPage({viewport: {width, height}, deviceScaleFactor: scale});
    await page.goto(`file://${path.join(tmp, 'brand.html')}?${mode}`);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForLoadState('networkidle');
    const target = mode === 'board' ? page.locator('#board') : page;
    await target.screenshot({path: path.join(media, file)});
    await page.close();
  }
} finally {
  await browser.close();
  fs.rmSync(tmp, {recursive: true, force: true});
}
console.log(jobs.map(j => `docs/media/${j[4]}`).join(', '));
