import { COMMANDS, isCommand } from './commands.js';

const REQUEST_ID_RE = /^[A-Za-z0-9-]{8,64}$/;
const LATENCY_WINDOW = 20;

// Input-agnostic command dispatch. Every input source (browser buttons,
// keyboard, and later Neural Band or Roku-bound sources) ends up here with a
// command name; the target decides how to deliver it.
export function createDispatcher({
  target,
  commands = COMMANDS,
  now = () => performance.now(),
  maxQueue = 3,
  maxPerSecond = 25,
  log = () => {},
}) {
  const lastSentAt = new Map();
  const seenRequestIds = new Map();
  const recentTimes = [];
  const latencies = [];
  const stats = { sent: 0, failed: 0, suppressed: 0, last: null };

  function reject(status, error, message) {
    stats.suppressed += status === 400 ? 0 : 1;
    return { ok: false, status, error, message };
  }

  async function dispatch({ command, requestId, source = 'unknown' } = {}) {
    if (!isCommand(command)) return reject(400, 'unknown_command', 'Command is not in the allowlist');
    if (requestId !== undefined && (typeof requestId !== 'string' || !REQUEST_ID_RE.test(requestId))) {
      return reject(400, 'bad_request_id', 'requestId must be 8-64 alphanumeric/dash characters');
    }

    const t = now();

    // Same request delivered twice (retry, double submit).
    if (requestId) {
      if (seenRequestIds.has(requestId)) return reject(409, 'duplicate_request', 'Request already handled');
      seenRequestIds.set(requestId, t);
      if (seenRequestIds.size > 500) seenRequestIds.delete(seenRequestIds.keys().next().value);
    }

    // Same command faster than a human could intend it (bounce, ghost click).
    const guard = commands[command].repeatGuardMs;
    if (t - (lastSentAt.get(command) ?? -Infinity) < guard) {
      return reject(429, 'duplicate_suppressed', `Repeated ${command} within ${guard} ms`);
    }

    // Safety net against runaway input.
    while (recentTimes.length && t - recentTimes[0] > 1000) recentTimes.shift();
    if (recentTimes.length >= maxPerSecond) return reject(429, 'rate_limited', 'Too many commands per second');

    // Don't build a backlog that keeps moving the TV after the user stops.
    if (target.queueDepth >= maxQueue) return reject(503, 'busy', 'TV is still processing earlier commands');

    lastSentAt.set(command, t);
    recentTimes.push(t);

    try {
      const { latencyMs, mode } = await target.send(command);
      latencies.push(latencyMs);
      if (latencies.length > LATENCY_WINDOW) latencies.shift();
      stats.sent++;
      stats.last = { command, source, latencyMs, mode, at: Date.now() };
      log(`${command.padEnd(11)} ${latencyMs.toFixed(0).padStart(5)} ms  ${mode}  (${source})`);
      return { ok: true, status: 200, command, latencyMs, mode };
    } catch (err) {
      stats.failed++;
      lastSentAt.delete(command);
      const unavailable = err.code === 'TARGET_UNAVAILABLE';
      log(`${command} failed: ${err.message}`);
      return { ok: false, status: unavailable ? 503 : 502, error: unavailable ? 'tv_unavailable' : 'tv_error', message: err.message };
    }
  }

  function status() {
    const avg = latencies.length ? latencies.reduce((a, b) => a + b, 0) / latencies.length : null;
    return {
      sent: stats.sent,
      failed: stats.failed,
      suppressed: stats.suppressed,
      last: stats.last,
      avgLatencyMs: avg,
      queueDepth: target.queueDepth,
    };
  }

  return { dispatch, status };
}
