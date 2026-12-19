import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { ShellSession } from './shell-session.js';
import {
  eventSize,
  keyPressShellLine,
  parseInputDevices,
  parseKeyLayout,
  parseKeyLayoutFiles,
} from './evdev.js';

// Input devices to inject into, in order of preference. "amzkeyboard" is a
// virtual keyboard that Fire OS keeps registered; the physical remote node only
// exists while the remote is paired.
const PREFERRED_INPUT_DEVICES = ['amzkeyboard', 'Amazon Fire TV Remote'];
const RECONNECT_DELAYS_MS = [1000, 2000, 5000, 10000];

export class TargetUnavailableError extends Error {
  code = 'TARGET_UNAVAILABLE';
}

// Fire TV over ADB. Every shell line it can ever send is built here, at
// connect time, from the server-side command table. Requests only pick one.
export class FireTvTarget extends EventEmitter {
  #opts;
  #session = null;
  #plans = new Map();
  #state = 'idle';
  #error = null;
  #device = {};
  #attempt = 0;
  #reconnectTimer = null;
  #stopped = false;

  constructor({ tvAddress, adbPath = 'adb', injectMode = 'auto', commands, log = () => {}, spawnFn, execFileFn = execFile }) {
    super();
    this.#opts = { tvAddress, adbPath, injectMode, commands, log, spawnFn, execFileFn };
  }

  get name() {
    return 'firetv';
  }

  get queueDepth() {
    return this.#session?.pending ?? 0;
  }

  start() {
    this.#stopped = false;
    this.#connect();
  }

  stop() {
    this.#stopped = true;
    clearTimeout(this.#reconnectTimer);
    this.#session?.close();
  }

  async send(commandName) {
    const plan = this.#plans.get(commandName);
    if (this.#state !== 'connected' || !this.#session || this.#session.closed) {
      throw new TargetUnavailableError(`Fire TV is ${this.#state}`);
    }
    if (!plan) throw new TargetUnavailableError(`"${commandName}" is unavailable on this TV`);
    const result = await this.#session.run(plan.line);
    if (result.exitCode !== 0) {
      throw new Error(`TV rejected ${commandName}: ${result.output.trim() || `exit ${result.exitCode}`}`);
    }
    return { latencyMs: result.ms, mode: plan.mode };
  }

  status() {
    const modes = {};
    for (const [name, plan] of this.#plans) modes[name] = plan.mode;
    return {
      type: 'firetv',
      state: this.#state,
      address: this.#opts.tvAddress,
      error: this.#error,
      ...this.#device,
      commandModes: modes,
    };
  }

  #setState(state, error = null) {
    this.#state = state;
    this.#error = error;
    this.emit('state', state);
  }

  async #connect() {
    const { tvAddress, adbPath, log, spawnFn } = this.#opts;
    this.#setState('connecting');
    try {
      await this.#adbConnect();
      const session = new ShellSession({ command: adbPath, args: ['-s', tvAddress, 'shell'], spawnFn });
      this.#session = session;
      session.on('close', ({ reason, stderr }) => {
        if (this.#session !== session) return;
        this.#plans.clear();
        if (this.#stopped) return this.#setState('stopped');
        const msg = stderr || reason;
        log(`Fire TV disconnected: ${msg}`);
        this.#setState('disconnected', msg);
        this.#scheduleReconnect();
      });
      await this.#probe(session);
      this.#attempt = 0;
      this.#setState('connected');
      const evdev = [...this.#plans.values()].filter((p) => p.mode === 'evdev').length;
      log(`Fire TV connected: ${this.#device.model} (${this.#device.fireOs}), ` +
        `${evdev}/${this.#plans.size} commands via evdev${this.#device.inputDevice ? ` on ${this.#device.inputDevice}` : ''}`);
    } catch (err) {
      if (this.#stopped) return;
      log(`Fire TV connect failed: ${err.message}`);
      const failed = this.#session;
      this.#session = null; // so its 'close' handler doesn't schedule a second reconnect
      failed?.close();
      this.#setState('disconnected', err.message);
      this.#scheduleReconnect();
    }
  }

  #scheduleReconnect() {
    if (this.#stopped) return;
    clearTimeout(this.#reconnectTimer);
    const delay = RECONNECT_DELAYS_MS[Math.min(this.#attempt++, RECONNECT_DELAYS_MS.length - 1)];
    this.#reconnectTimer = setTimeout(() => this.#connect(), delay);
  }

  // `adb connect` is idempotent; it re-attaches after Wi-Fi drops or TV sleep.
  #adbConnect() {
    const { adbPath, tvAddress, execFileFn } = this.#opts;
    return new Promise((resolve, reject) => {
      execFileFn(adbPath, ['connect', tvAddress], { timeout: 6000 }, (err, stdout = '', stderr = '') => {
        const out = `${stdout}${stderr}`.trim();
        if (err) return reject(new Error(out || err.message));
        if (/unable|cannot|failed|refused/i.test(out)) return reject(new Error(out));
        resolve(out);
      });
    });
  }

  async #probe(session) {
    const { injectMode, commands } = this.#opts;
    const run = async (line) => (await session.run(line, { timeoutMs: 8000 })).output;

    const [model = '', fireOs = '', abi = ''] = (await run(
      'getprop ro.product.model; getprop ro.build.version.name; getprop ro.product.cpu.abi',
    )).split('\n').map((s) => s.trim());
    this.#device = { model, fireOs, abi, inputDevice: null, eventSize: null };

    const evdev = injectMode === 'input' ? null : await this.#resolveEvdev(run, abi);
    if (injectMode === 'evdev' && !evdev) throw new Error('FIRETV_INJECT=evdev but no usable input device was found');

    this.#plans.clear();
    for (const [name, def] of Object.entries(commands)) {
      if (evdev && evdev.layout.get(def.scancode) === def.layoutLabel) {
        this.#plans.set(name, { mode: 'evdev', line: keyPressShellLine(evdev.path, def.scancode, evdev.size) });
      } else if (injectMode !== 'evdev') {
        this.#plans.set(name, { mode: 'input', line: `input keyevent ${def.androidKeycode}` });
      }
    }
  }

  // Find a writable input device whose key layout maps our scancodes the way
  // we expect. Returns null (fall back to `input keyevent`) if anything is off.
  async #resolveEvdev(run, abi) {
    const { log, injectMode } = this.#opts;
    const is64 = abi.includes('64');
    if (is64 && injectMode === 'auto') {
      // The 24-byte event layout is standard but untested on a real Fire TV.
      log(`64-bit userspace (${abi}): using \`input keyevent\`. Set FIRETV_INJECT=evdev to try raw injection.`);
      return null;
    }
    const devices = parseInputDevices(await run('cat /proc/bus/input/devices'));
    const layouts = parseKeyLayoutFiles(await run('dumpsys input | grep -E "^ +(Path|KeyLayoutFile):"'));

    for (const wanted of PREFERRED_INPUT_DEVICES) {
      const dev = devices.find((d) => d.name === wanted);
      if (!dev) continue;
      const path = `/dev/input/${dev.event}`;
      const klPath = layouts.get(path);
      if (!klPath || !/^\/[\w./-]+\.kl$/.test(klPath)) continue;
      const layout = parseKeyLayout(await run(`cat ${klPath}`));
      const writable = await canWrite(run, path);
      if (!writable) {
        log(`Input device ${path} (${wanted}) is not writable by the ADB shell`);
        continue;
      }
      const size = eventSize(is64);
      this.#device.inputDevice = `${path} (${wanted})`;
      this.#device.eventSize = size;
      return { path, layout, size };
    }
    log('No usable evdev input device found; falling back to `input keyevent` (~1.4 s per key)');
    return null;
  }
}

// Opening the node for write (zero bytes) checks permission without injecting.
async function canWrite(run, path) {
  const out = await run(`print -n '' > ${path} && echo writable`);
  return out.includes('writable');
}
