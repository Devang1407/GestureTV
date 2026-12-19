import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';

// One long-lived `adb shell` process. Lines are executed strictly in FIFO
// order; each is followed by a unique end marker carrying the exit status so
// its output and round-trip time can be attributed to the right caller.
// Keeping the shell open avoids the ~1.4 s cost of a fresh `adb shell` per key.
export class ShellSession extends EventEmitter {
  #child;
  #queue = [];
  #current = null;
  #stdout = '';
  #stderrTail = '';
  #seq = 0;
  #closed = false;
  #timeoutMs;

  constructor({ command, args = [], timeoutMs = 4000, spawnFn = spawn }) {
    super();
    this.#timeoutMs = timeoutMs;
    this.#child = spawnFn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    this.#child.stdout.setEncoding('utf8');
    this.#child.stderr.setEncoding('utf8');
    this.#child.stdout.on('data', (chunk) => this.#onStdout(chunk));
    this.#child.stderr.on('data', (chunk) => {
      this.#stderrTail = (this.#stderrTail + chunk).slice(-500);
    });
    this.#child.stdin.on('error', () => {}); // surfaced via 'close'
    this.#child.on('error', (err) => this.#shutdown(err.message));
    this.#child.on('close', (code) => this.#shutdown(`adb shell exited (code ${code})`));
  }

  get closed() {
    return this.#closed;
  }

  // Commands waiting or in flight.
  get pending() {
    return this.#queue.length + (this.#current ? 1 : 0);
  }

  run(line, { timeoutMs = this.#timeoutMs } = {}) {
    if (this.#closed) return Promise.reject(new Error('ADB shell is not running'));
    return new Promise((resolve, reject) => {
      this.#queue.push({ line, timeoutMs, resolve, reject });
      this.#pump();
    });
  }

  close() {
    this.#child.kill();
    this.#shutdown('closed');
  }

  #pump() {
    if (this.#current || this.#closed || this.#queue.length === 0) return;
    const job = this.#queue.shift();
    job.marker = `__GTV_${++this.#seq}__`;
    job.timer = setTimeout(() => {
      // A wedged shell cannot be trusted to stay in sync; restart it.
      job.reject(new Error(`ADB command timed out after ${job.timeoutMs} ms`));
      this.#current = null;
      this.#child.kill();
      this.#shutdown('timed out');
    }, job.timeoutMs);
    this.#current = job;
    job.startedAt = performance.now();
    this.#child.stdin.write(`{ ${job.line}; } 2>&1; echo "${job.marker}$?"\n`);
  }

  #onStdout(chunk) {
    this.#stdout += chunk;
    const job = this.#current;
    if (!job) {
      this.#stdout = this.#stdout.slice(-4096);
      return;
    }
    const match = this.#stdout.match(new RegExp(`${job.marker}(\\d+)\\r?\\n`));
    if (!match) return;
    const ms = performance.now() - job.startedAt;
    const output = this.#stdout.slice(0, match.index);
    this.#stdout = this.#stdout.slice(match.index + match[0].length);
    clearTimeout(job.timer);
    this.#current = null;
    job.resolve({ output, exitCode: Number(match[1]), ms });
    this.#pump();
  }

  #shutdown(reason) {
    if (this.#closed) return;
    this.#closed = true;
    const err = new Error(`ADB shell closed: ${reason}`);
    if (this.#current) {
      clearTimeout(this.#current.timer);
      this.#current.reject(err);
      this.#current = null;
    }
    for (const job of this.#queue.splice(0)) job.reject(err);
    this.emit('close', { reason, stderr: this.#stderrTail.trim() });
  }
}
