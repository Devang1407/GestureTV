// Writes public/THIRD_PARTY_NOTICES.txt (shipped in dist/) from the license
// and NOTICE files of the packages bundled into the app.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLED = [
  '@wearables-ui-toolkit/mrbd',
  '@wearables-ui-toolkit/foundation',
  '@wearables-ui-toolkit/androidx-shapes',
  'react',
  'react-dom',
  'scheduler',
  'react-router',
  'react-router-dom',
  'cookie',
  'set-cookie-parser',
];

const read = (dir, name) => {
  const file = path.join(dir, name);
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : null;
};

const sections = BUNDLED.map(name => {
  const dir = path.join(appDir, 'node_modules', name);
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const parts = [`${pkg.name} ${pkg.version} (${pkg.license})`, '-'.repeat(72)];
  const notice = read(dir, 'NOTICE');
  if (notice) parts.push('NOTICE:', notice, '');
  const license = ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'LICENCE'].map(f => read(dir, f)).find(Boolean);
  if (!license) throw new Error(`No license text found in ${name}; notices would be incomplete.`);
  parts.push(license);
  return parts.join('\n');
});

const header = `GestureTV glasses app: third-party notices

This build bundles the packages below. GestureTV's own code is MIT licensed
(see the repository LICENSE). UI Toolkit for Meta Ray-Ban Display:
https://github.com/meta/meta-ray-ban-display-ui-toolkit-web

The @wearables-ui-toolkit/icons package (Meta Wearables Developer Terms,
https://wearables.developer.meta.com/terms/) is a declared dependency but no
icons are imported, so none are included in this build. No font files are
bundled; the UI Toolkit's App component may request Noto Sans from Google
Fonts at runtime.
`;

fs.mkdirSync(path.join(appDir, 'public'), {recursive: true});
fs.writeFileSync(
  path.join(appDir, 'public', 'THIRD_PARTY_NOTICES.txt'),
  [header, ...sections].join(`\n\n${'='.repeat(72)}\n\n`) + '\n',
);
console.log(`Wrote public/THIRD_PARTY_NOTICES.txt (${BUNDLED.length} packages)`);
