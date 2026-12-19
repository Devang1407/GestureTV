import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// The bridge only ever listens on loopback. This is intentionally not
// configurable: ADB must never be reachable from the network.
export const BIND_HOST = '127.0.0.1';

const ADDRESS_RE = /^(?:\d{1,3}(?:\.\d{1,3}){3}|[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*):\d{1,5}$/;
const INJECT_MODES = new Set(['auto', 'evdev', 'input']);

export function loadEnvFile(file = path.join(ROOT_DIR, '.env')) {
  try {
    process.loadEnvFile(file);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
}

export function parseConfig(env) {
  const errors = [];

  const tvAddress = (env.FIRETV_ADDRESS || '').trim();
  if (!tvAddress) errors.push('FIRETV_ADDRESS is required (e.g. 192.168.1.50:5555). Copy .env.example to .env.');
  else if (!ADDRESS_RE.test(tvAddress)) errors.push(`FIRETV_ADDRESS "${tvAddress}" must look like host:port`);

  const port = Number(env.PORT || 8790);
  if (!Number.isInteger(port) || port < 1 || port > 65535) errors.push(`PORT "${env.PORT}" is not a valid port`);

  const injectMode = (env.FIRETV_INJECT || 'auto').trim();
  if (!INJECT_MODES.has(injectMode)) errors.push(`FIRETV_INJECT must be one of: ${[...INJECT_MODES].join(', ')}`);

  const adbPath = (env.ADB_PATH || 'adb').trim();

  if (errors.length) {
    const err = new Error(errors.join('\n'));
    err.code = 'CONFIG';
    throw err;
  }
  return Object.freeze({ tvAddress, port, injectMode, adbPath });
}
