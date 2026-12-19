// Pre-deploy leak audit of the built glasses app (glasses/dist), which is
// published as public static assets by the GestureTV Worker.
//
// Exits non-zero if the build contains anything that looks like a private
// address, a bridge endpoint, a secret, or an unexpected file type.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const stage = path.join(appDir, 'dist');

if (!fs.existsSync(path.join(stage, 'index.html'))) {
  console.error('dist/ is missing; run `npm run build` first');
  process.exit(1);
}

const files = [];
(function walk(dir) {
  for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else files.push(path.relative(stage, full));
  }
})(stage);

const problems = [];
const ALLOWED_FILE = /^(index\.html|icon\.png|_headers|THIRD_PARTY_NOTICES\.txt|assets\/index-[\w-]+\.(js|css))$/;
for (const file of files) {
  if (!ALLOWED_FILE.test(file.split(path.sep).join('/'))) problems.push(`unexpected file: ${file}`);
}

const CHECKS = [
  ['private IPv4 (10/8)', /(?<![\d.])10\.\d{1,3}\.\d{1,3}\.\d{1,3}(?![\d.])/],
  ['private IPv4 (172.16/12)', /(?<![\d.])172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}(?![\d.])/],
  // The app talks to its own origin; a hard-coded deployment URL would be account-specific.
  ['hard-coded deployment URL', /https?:\/\/[\w.-]+\.(workers\.dev|vercel\.app|pages\.dev)/i],
  ['private IPv4 (192.168/16)', /(?<![\d.])192\.168\.\d{1,3}\.\d{1,3}(?![\d.])/],
  // React Router uses the bare literal "http://localhost" only as a URL-parsing
  // base when no window exists; any localhost with a port or path still fails.
  ['loopback address', /127\.0\.0\.1|\[::1\]|\blocalhost(?![`'"])/],
  ['bridge port 8790', /\b8790\b/],
  ['ADB port 5555', /:5555\b/],
  ['bridge API path', /\/api\/(command|status)\b/],
  ['bridge or ADB config', /FIRETV_|ADB_PATH|\badb (shell|connect)\b/i],
  ['.env reference', /(^|[^\w])\.env\b/],
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['cloud/API token', /\b(AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{36}|sk-[A-Za-z0-9]{20,}|xox[bp]-[A-Za-z0-9-]+)\b/],
];
for (const file of files) {
  if (file.endsWith('.png')) continue;
  const text = fs.readFileSync(path.join(stage, file), 'utf8');
  for (const [label, re] of CHECKS) {
    const m = text.match(re);
    if (m) {
      const at = m.index ?? 0;
      problems.push(`${label} in ${file}: …${text.slice(Math.max(0, at - 40), at + 40).replace(/\s+/g, ' ')}…`);
    }
  }
}

const notices = fs.readFileSync(path.join(stage, 'THIRD_PARTY_NOTICES.txt'), 'utf8');
for (const pkg of ['@wearables-ui-toolkit/mrbd', '@wearables-ui-toolkit/foundation', 'react-dom', 'Apache License']) {
  if (!notices.includes(pkg)) problems.push(`THIRD_PARTY_NOTICES.txt is missing ${pkg}`);
}

console.log(`Audited ${files.length} files in ${path.relative(appDir, stage)}/:`);
for (const file of files.sort()) console.log(`  ${file}  ${fs.statSync(path.join(stage, file)).size} B`);
if (problems.length) {
  console.error(`\nAudit FAILED (${problems.length}):`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log('\nAudit passed: no private/loopback addresses, bridge endpoints, .env references or secrets; notices present.');
