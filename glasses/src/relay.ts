// Connection to the GestureTV relay (see ../../relay/PROTOCOL.md).
//
// The glasses pair once with an 8-digit code shown on the Mac, then keep one
// authenticated WebSocket open while the app is visible. Commands are sent
// once and never retried: a lost reply is reported as "no reply" so a toggle
// like Play/Pause can't fire twice. Credentials stay in this origin's
// localStorage; no TV or home-network address ever reaches this app.
import type {CommandName} from './commands';
import {type SendResult, store} from './store';

// The relay is served by the same Worker as this app, so it lives at this
// page's own origin. VITE_RELAY_URL overrides that for split deployments.
export const RELAY_URL = import.meta.env.VITE_RELAY_URL ?? window.location.origin;
const STORAGE_KEY = 'gesturetv.relay';
const REPLY_TIMEOUT_MS = 3000;
const PING_MS = 25_000;
const RECONNECT_MS = [1000, 2000, 5000, 10000];

interface Credentials {
  relay: string;
  homeId: string;
  deviceToken: string;
}

function load(): Credentials | null {
  try {
    const c: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    if (c && typeof c === 'object' && 'homeId' in c && 'deviceToken' in c && 'relay' in c
      && typeof c.homeId === 'string' && typeof c.deviceToken === 'string' && typeof c.relay === 'string') {
      return {relay: c.relay, homeId: c.homeId, deviceToken: c.deviceToken};
    }
  } catch {
    // Unavailable or corrupt storage: treat as unpaired.
  }
  return null;
}
function save(c: Credentials | null) {
  try {
    if (c) localStorage.setItem(STORAGE_KEY, JSON.stringify(c));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage unavailable: pairing lasts for this session only.
  }
}

let creds = load();
let ws: WebSocket | null = null;
let attempt = 0;
let reconnectTimer = 0;
let pingTimer = 0;
const pending = new Map<string, {start: number; resolve: (r: SendResult) => void; timer: number}>();

const tvLabel = (tv: unknown) =>
  tv && typeof tv === 'object' && 'model' in tv && typeof tv.model === 'string' ? tv.model : null;

function settleAll(error: string) {
  for (const [id, p] of pending) {
    clearTimeout(p.timer);
    p.resolve({ok: false, rttMs: performance.now() - p.start, error});
    pending.delete(id);
  }
}

function send(command: CommandName): Promise<SendResult> {
  return new Promise(resolve => {
    const start = performance.now();
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      resolve({ok: false, rttMs: 0, error: 'not_connected'});
      return;
    }
    const id = crypto.randomUUID();
    const timer = window.setTimeout(() => {
      pending.delete(id);
      resolve({ok: false, rttMs: performance.now() - start, error: 'no_reply'});
    }, REPLY_TIMEOUT_MS);
    pending.set(id, {start, resolve, timer});
    ws.send(JSON.stringify({type: 'cmd', id, command}));
  });
}

function disconnect() {
  clearTimeout(reconnectTimer);
  clearInterval(pingTimer);
  if (ws) {
    ws.onclose = null;
    ws.close(1000);
    ws = null;
  }
  store.setTransport(null);
  settleAll('not_connected');
}

function connect() {
  if (!creds || ws || document.visibilityState !== 'visible') return;
  store.setLink('connecting');
  const c = creds;
  const socket = new WebSocket(`${c.relay.replace(/^http/, 'ws')}/v1/homes/${c.homeId}/device`);
  ws = socket;
  socket.onopen = () => socket.send(JSON.stringify({type: 'auth', token: c.deviceToken}));
  socket.onmessage = e => {
    if (e.data === 'pong' || typeof e.data !== 'string') return;
    let msg: {type?: string; id?: string; ok?: boolean; latencyMs?: number; error?: string; mac?: boolean; tv?: unknown};
    try { msg = JSON.parse(e.data); } catch { return; }
    if (msg.type === 'ready' || msg.type === 'status') {
      attempt = 0;
      store.setTransport(send);
      store.setLink(msg.mac ? 'ready' : 'mac_offline', tvLabel(msg.tv));
      clearInterval(pingTimer);
      pingTimer = window.setInterval(() => socket.readyState === WebSocket.OPEN && socket.send('ping'), PING_MS);
    } else if (msg.type === 'res' && msg.id) {
      const p = pending.get(msg.id);
      if (!p) return;
      clearTimeout(p.timer);
      pending.delete(msg.id);
      p.resolve({ok: msg.ok === true, rttMs: performance.now() - p.start, latencyMs: msg.latencyMs, error: msg.error});
    }
  };
  socket.onclose = e => {
    ws = null;
    clearInterval(pingTimer);
    store.setTransport(null);
    settleAll('not_connected');
    if (e.code === 4401) {
      // Unpaired from the Mac (or the home was reset): forget the credentials.
      creds = null;
      save(null);
      store.setLink('unpaired', null);
      return;
    }
    if (!creds) return;
    store.setLink('connecting');
    const delay = RECONNECT_MS[Math.min(attempt++, RECONNECT_MS.length - 1)];
    reconnectTimer = window.setTimeout(connect, delay);
  };
}

// Meta guidance: close sockets while the app is hidden; reopen when visible.
function onVisibility() {
  if (document.visibilityState === 'visible') connect();
  else disconnect();
}

export function startRelay(): () => void {
  store.setLink(creds ? 'connecting' : 'unpaired', null);
  connect();
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pagehide', disconnect);
  return () => {
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pagehide', disconnect);
    disconnect();
  };
}

export const isPaired = () => creds !== null;

// Accepts "1234 5678", "1234-5678", or dictation like "12 34 56 78".
export function normalizeCode(input: string): string | null {
  const digits = input.replace(/\D/g, '');
  return digits.length === 8 ? digits : null;
}

export async function pair(code: string): Promise<{ok: true} | {ok: false; error: string}> {
  let r: Response;
  try {
    r = await fetch(`${RELAY_URL}/v1/pair`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({code, name: 'GestureTV glasses'}),
    });
  } catch {
    return {ok: false, error: 'Could not reach the relay. Check the connection.'};
  }
  if (r.status === 404) return {ok: false, error: 'Code not valid or expired. Get a new one on the Mac.'};
  if (r.status === 429) return {ok: false, error: 'Too many attempts. Wait a few minutes.'};
  if (!r.ok) return {ok: false, error: `Pairing failed (HTTP ${r.status}).`};
  const body: unknown = await r.json();
  if (!body || typeof body !== 'object' || !('homeId' in body) || !('deviceToken' in body)
    || typeof body.homeId !== 'string' || typeof body.deviceToken !== 'string') {
    return {ok: false, error: 'Unexpected reply from the relay.'};
  }
  disconnect();
  creds = {relay: RELAY_URL, homeId: body.homeId, deviceToken: body.deviceToken};
  save(creds);
  attempt = 0;
  connect();
  return {ok: true};
}
