// Transport: turns a command name into a request to the local bridge.
// Knows nothing about where the command came from (button, keyboard, and
// later Neural Band), so new input sources plug in without touching this.

const DEFAULT_GUARD_MS = 60;

export function createRemoteClient() {
  const guards = new Map();
  const lastSentAt = new Map();

  return {
    setCommandList(list) {
      for (const { name, repeatGuardMs } of list) guards.set(name, repeatGuardMs);
    },

    async send(command, source) {
      // First line of duplicate protection; the server enforces the same rule.
      const t = performance.now();
      const guard = guards.get(command) ?? DEFAULT_GUARD_MS;
      if (t - (lastSentAt.get(command) ?? -Infinity) < guard) {
        return { ok: false, error: 'duplicate_suppressed', local: true };
      }
      lastSentAt.set(command, t);

      try {
        const res = await fetch('/api/command', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ command, source, requestId: crypto.randomUUID() }),
        });
        const body = await res.json();
        return { ...body, rttMs: performance.now() - t };
      } catch (err) {
        return { ok: false, error: 'bridge_unreachable', message: err.message, rttMs: performance.now() - t };
      }
    },

    async status() {
      const res = await fetch('/api/status', { cache: 'no-store' });
      if (!res.ok) throw new Error(`status ${res.status}`);
      return res.json();
    },
  };
}
