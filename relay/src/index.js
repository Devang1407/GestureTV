// GestureTV Worker: serves the glasses app (static assets) and the relay API
// under /v1 (Cloudflare Worker + Durable Objects). See ../PROTOCOL.md.
//
// A "home" is one receiver (the Fire TV app, or the computer bridge connector)
// plus the devices (glasses) paired to it. Creating a home requires the
// deployment's SETUP_TOKEN secret; without it, home creation is disabled.
// The relay stores only SHA-256 hashes of secrets and device tokens, forwards
// only allowlisted command names, never queues commands, and never sees TV
// addresses or anything about the local network.
import {DurableObject} from 'cloudflare:workers';
import {isCommand} from './commands.js';

const MSG_ID = /^[A-Za-z0-9-]{8,64}$/;
const CODE = /^\d{8}$/;
const DEVICE_ID = /^[A-Za-z0-9_-]{8}$/;
const CODE_TTL_MS = 2 * 60_000;
const MAX_DEVICES = 10;
const MAX_MESSAGE = 512;
const DAY_MS = 24 * 3_600_000;
const DEVICE_IDLE_TTL_MS = 90 * DAY_MS; // a device unused this long must pair again
const HOME_IDLE_TTL_MS = 180 * DAY_MS;  // a home with no activity this long is deleted
const LAST_SEEN_RESOLUTION_MS = 3_600_000;
const LOBBY_PRUNE_MS = 3_600_000;

// ---------------------------------------------------------------- helpers
const b64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const randomToken = (bytes = 32) => b64url(crypto.getRandomValues(new Uint8Array(bytes)));
async function sha256(text) {
  return b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))));
}
function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers},
  });
}
function bearer(req) {
  const m = /^Bearer ([A-Za-z0-9_-]{20,100})$/.exec(req.headers.get('Authorization') ?? '');
  return m ? m[1] : null;
}
// The app served by this Worker (same origin) is always allowed; extra
// origins can be listed in ALLOWED_ORIGINS.
function corsFor(env, origin, req) {
  if (!origin) return null;
  const allowed = (env.ALLOWED_ORIGINS ?? '').split(',').map(s => s.trim()).filter(Boolean);
  return origin === new URL(req.url).origin || allowed.includes(origin)
    ? {'Access-Control-Allow-Origin': origin, Vary: 'Origin'}
    : null;
}
const clientIp = req => req.headers.get('CF-Connecting-IP') ?? 'unknown';
const lobby = env => env.LOBBY.get(env.LOBBY.idFromName('lobby'));
const home = (env, id) => env.HOME.get(env.HOME.idFromName(id));
const internal = (stub, path, body) =>
  stub.fetch(`https://internal${path}`, {method: 'POST', body: JSON.stringify(body ?? {})});

// Compares secrets by hash so timing doesn't depend on the secret's content.
async function sameSecret(given, expected) {
  if (!given || !expected) return false;
  return (await sha256(given)) === (await sha256(expected));
}

// ---------------------------------------------------------------- router
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const origin = req.headers.get('Origin');

    if ((url.pathname === '/v1' || url.pathname === '/v1/') && req.method === 'GET') {
      return json({service: 'gesturetv-relay', protocol: 1, setup: Boolean(env.SETUP_TOKEN)});
    }

    // Receivers create a home with the deployment's setup token.
    if (url.pathname === '/v1/homes' && req.method === 'POST') {
      if (origin) return json({error: 'forbidden_origin'}, 403);
      if (!env.SETUP_TOKEN) return json({error: 'setup_disabled'}, 403);
      const limit = await internal(lobby(env), '/limit', {key: `home:${clientIp(req)}`, max: 10, windowMs: 3_600_000});
      if (!limit.ok) return json({error: 'rate_limited'}, 429);
      if (!(await sameSecret(bearer(req), env.SETUP_TOKEN))) return json({error: 'unauthorized'}, 401);
      const homeId = randomToken(16);
      const homeSecret = randomToken(32);
      await internal(home(env, homeId), '/init', {homeId, secretHash: await sha256(homeSecret)});
      return json({homeId, homeSecret}, 201);
    }

    // Receiver-only administration (Bearer home secret, never from a browser).
    const admin = url.pathname.match(/^\/v1\/homes\/([A-Za-z0-9_-]{22})(?:\/(pairing-codes|revoke-devices|devices)(?:\/([A-Za-z0-9_-]{8})\/revoke)?)?$/);
    if (admin && !(req.headers.get('Upgrade') === 'websocket')) {
      if (origin) return json({error: 'forbidden_origin'}, 403);
      const secret = bearer(req);
      if (!secret) return json({error: 'unauthorized'}, 401);
      const [, homeId, action, deviceId] = admin;
      const route = `${req.method} ${action ?? ''}${deviceId ? '/revoke' : ''}`;
      const actions = {
        'POST pairing-codes': '/pairing-codes',
        'POST revoke-devices': '/revoke-devices',
        'GET devices': '/devices',
        'POST devices/revoke': '/revoke-device',
        'DELETE ': '/delete',
      };
      if (!actions[route]) return json({error: 'not_found'}, 404);
      return internal(home(env, homeId), actions[route], {secretHash: await sha256(secret), deviceId});
    }

    // Glasses redeem a pairing code for a device token.
    if (url.pathname === '/v1/pair') {
      const cors = corsFor(env, origin, req);
      if (req.method === 'OPTIONS') {
        return cors
          ? new Response(null, {status: 204, headers: {...cors, 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '600'}})
          : new Response(null, {status: 403});
      }
      if (req.method !== 'POST' || !cors) return json({error: 'forbidden_origin'}, 403);
      let body;
      try { body = await req.json(); } catch { return json({error: 'bad_request'}, 400, cors); }
      if (!CODE.test(body?.code ?? '')) return json({error: 'invalid_code'}, 400, cors);
      const redeemed = await internal(lobby(env), '/redeem', {code: body.code, ip: clientIp(req)});
      if (!redeemed.ok) return json(await redeemed.json(), redeemed.status, cors);
      const {homeId} = await redeemed.json();
      const name = typeof body.name === 'string' ? body.name.replace(/[^\w .-]/g, '').slice(0, 32) : '';
      const issued = await internal(home(env, homeId), '/device-token', {name});
      if (!issued.ok) return json({error: 'pairing_failed'}, 500, cors);
      const {deviceToken} = await issued.json();
      return json({homeId, deviceToken}, 200, cors);
    }

    // Persistent sockets: the receiver ("mac") and paired devices.
    const socket = url.pathname.match(/^\/v1\/homes\/([A-Za-z0-9_-]{22})\/(mac|device)$/);
    if (socket) {
      if (req.headers.get('Upgrade') !== 'websocket') return json({error: 'expected_websocket'}, 426);
      const role = socket[2];
      if (role === 'mac' && origin) return json({error: 'forbidden_origin'}, 403);
      if (role === 'device' && !corsFor(env, origin, req)) return json({error: 'forbidden_origin'}, 403);
      return home(env, socket[1]).fetch(new Request(`https://internal/ws/${role}`, req));
    }

    // Anything else that reaches the Worker belongs to the static app.
    if (!url.pathname.startsWith('/v1/') && env.ASSETS) return env.ASSETS.fetch(req);
    return json({error: 'not_found'}, 404);
  },
};

// ---------------------------------------------------------------- Lobby
// One global instance: maps short-lived pairing codes to homes and keeps
// per-IP rate limits. Codes are single use and expire after 2 minutes; an
// hourly alarm prunes expired codes and stale counters.
export class Lobby extends DurableObject {
  async fetch(req) {
    const path = new URL(req.url).pathname;
    const body = await req.json();
    const now = Date.now();
    await this.#schedulePrune(now);

    if (path === '/limit') return (await this.#allow(body.key, body.max, body.windowMs, now)) ? json({ok: true}) : json({error: 'rate_limited'}, 429);

    if (path === '/register') {
      await this.#forgetHome(body.homeId);
      let code;
      do code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 100_000_000).padStart(8, '0');
      while ((await this.ctx.storage.get(`code:${code}`))?.expiresAt > now);
      const expiresAt = now + CODE_TTL_MS;
      await this.ctx.storage.put({[`code:${code}`]: {homeId: body.homeId, expiresAt}, [`home:${body.homeId}`]: code});
      return json({code, expiresAt});
    }

    if (path === '/forget') {
      await this.#forgetHome(body.homeId);
      return json({ok: true});
    }

    if (path === '/redeem') {
      if (!(await this.#allow(`pair:${body.ip}`, 20, 10 * 60_000, now))) return json({error: 'rate_limited'}, 429);
      const entry = await this.ctx.storage.get(`code:${body.code}`);
      if (!entry || entry.expiresAt <= now) return json({error: 'invalid_code'}, 404);
      await this.ctx.storage.delete([`code:${body.code}`, `home:${entry.homeId}`]);
      return json({homeId: entry.homeId});
    }
    return json({error: 'not_found'}, 404);
  }

  async alarm() {
    const now = Date.now();
    const stale = [];
    for (const [key, value] of await this.ctx.storage.list({prefix: 'code:'})) {
      if (value.expiresAt <= now) stale.push(key, `home:${value.homeId}`);
    }
    for (const [key, value] of await this.ctx.storage.list({prefix: 'rl:'})) {
      if (now - value.start > value.windowMs) stale.push(key);
    }
    for (let i = 0; i < stale.length; i += 128) await this.ctx.storage.delete(stale.slice(i, i + 128));
    const remaining = (await this.ctx.storage.list({limit: 1})).size;
    if (remaining) await this.ctx.storage.setAlarm(now + LOBBY_PRUNE_MS);
  }

  async #schedulePrune(now) {
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(now + LOBBY_PRUNE_MS);
  }

  async #forgetHome(homeId) {
    const previous = await this.ctx.storage.get(`home:${homeId}`);
    if (previous) await this.ctx.storage.delete([`code:${previous}`, `home:${homeId}`]);
  }

  // Fixed-window counter.
  async #allow(key, max, windowMs, now) {
    const k = `rl:${key}`;
    const w = (await this.ctx.storage.get(k)) ?? {start: now, count: 0, windowMs};
    if (now - w.start > windowMs) { w.start = now; w.count = 0; }
    w.count++;
    w.windowMs = windowMs;
    await this.ctx.storage.put(k, w);
    return w.count <= max;
  }
}

// ---------------------------------------------------------------- Home
// One instance per home. Holds the receiver socket and device sockets using
// the WebSocket Hibernation API, so an idle home costs nothing. Devices that
// stay unused for 90 days expire; a home unused for 180 days deletes itself.
export class Home extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    // Client keep-alives are answered without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async #touchHome(now = Date.now()) {
    await this.ctx.storage.setAlarm(now + HOME_IDLE_TTL_MS);
  }

  async #liveDevices(now = Date.now()) {
    const devices = (await this.ctx.storage.get('devices')) ?? {};
    const live = Object.fromEntries(Object.entries(devices).filter(([, d]) => now - (d.lastSeenAt ?? d.pairedAt) < DEVICE_IDLE_TTL_MS));
    if (Object.keys(live).length !== Object.keys(devices).length) await this.ctx.storage.put('devices', live);
    return live;
  }

  async fetch(req) {
    const path = new URL(req.url).pathname;
    const storage = this.ctx.storage;

    if (path === '/init') {
      const {homeId, secretHash} = await req.json();
      if (await storage.get('secretHash')) return json({error: 'exists'}, 409);
      await storage.put({homeId, secretHash, devices: {}});
      await this.#touchHome();
      return json({ok: true}, 201);
    }

    if (path === '/device-token') {
      if (!(await storage.get('secretHash'))) return json({error: 'home_not_found'}, 404);
      const {name} = await req.json();
      const devices = await this.#liveDevices();
      const deviceToken = randomToken(32);
      const hash = await sha256(deviceToken);
      const now = Date.now();
      devices[hash] = {id: hash.slice(0, 8), name: name || 'glasses', pairedAt: now, lastSeenAt: now};
      const kept = Object.entries(devices).sort((a, b) => b[1].pairedAt - a[1].pairedAt).slice(0, MAX_DEVICES);
      await storage.put('devices', Object.fromEntries(kept));
      await this.#touchHome(now);
      return json({deviceToken});
    }

    const adminPaths = ['/pairing-codes', '/revoke-devices', '/devices', '/revoke-device', '/delete'];
    if (adminPaths.includes(path)) {
      const {secretHash, deviceId} = await req.json();
      if (!secretHash || secretHash !== (await storage.get('secretHash'))) return json({error: 'unauthorized'}, 401);
      await this.#touchHome();
      if (path === '/pairing-codes') {
        return internal(lobby(this.env), '/register', {homeId: await storage.get('homeId')});
      }
      if (path === '/devices') {
        const online = new Set(this.#authed('device').map(ws => ws.deserializeAttachment().deviceHash));
        const list = Object.entries(await this.#liveDevices()).map(([hash, d]) => ({
          id: d.id ?? hash.slice(0, 8), name: d.name ?? 'glasses', pairedAt: d.pairedAt, lastSeenAt: d.lastSeenAt ?? d.pairedAt, online: online.has(hash),
        }));
        return json({devices: list});
      }
      if (path === '/revoke-device') {
        if (!DEVICE_ID.test(deviceId ?? '')) return json({error: 'bad_request'}, 400);
        const devices = (await storage.get('devices')) ?? {};
        const hash = Object.keys(devices).find(h => (devices[h].id ?? h.slice(0, 8)) === deviceId);
        if (!hash) return json({error: 'not_found'}, 404);
        delete devices[hash];
        await storage.put('devices', devices);
        for (const ws of this.#authed('device')) if (ws.deserializeAttachment().deviceHash === hash) ws.close(4401, 'revoked');
        return json({ok: true});
      }
      if (path === '/revoke-devices') {
        await storage.put('devices', {});
        for (const ws of this.ctx.getWebSockets('device')) ws.close(4401, 'revoked');
        return json({ok: true});
      }
      // /delete: remove the home entirely.
      await internal(lobby(this.env), '/forget', {homeId: await storage.get('homeId')});
      for (const ws of this.ctx.getWebSockets()) ws.close(4401, 'home_deleted');
      await storage.deleteAlarm();
      await storage.deleteAll();
      return json({ok: true});
    }

    const ws = path.match(/^\/ws\/(mac|device)$/);
    if (ws) {
      if (!(await storage.get('secretHash'))) return json({error: 'home_not_found'}, 404);
      const role = ws[1];
      const sid = randomToken(9);
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server, [role, sid]);
      server.serializeAttachment({role, sid, authed: false});
      return new Response(null, {status: 101, webSocket: client});
    }
    return json({error: 'not_found'}, 404);
  }

  // Inactivity: delete the home (sockets still open count as activity).
  async alarm() {
    if (this.ctx.getWebSockets().length > 0) {
      await this.#touchHome();
      return;
    }
    const homeId = await this.ctx.storage.get('homeId');
    if (homeId) await internal(lobby(this.env), '/forget', {homeId});
    await this.ctx.storage.deleteAll();
  }

  #authed(role) {
    // readyState 1 = OPEN; a closing socket can still be listed during its close event.
    return this.ctx.getWebSockets(role).filter(ws => ws.readyState === 1 && ws.deserializeAttachment()?.authed);
  }
  #send(ws, msg) {
    try { ws.send(JSON.stringify(msg)); } catch { /* socket already closing */ }
  }
  #macStatus() {
    const [mac] = this.#authed('mac');
    return {type: 'status', mac: Boolean(mac), tv: mac?.deserializeAttachment().tv ?? null};
  }
  #broadcastStatus() {
    const status = this.#macStatus();
    for (const d of this.#authed('device')) this.#send(d, status);
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== 'string' || raw.length > MAX_MESSAGE) return ws.close(1009, 'too_big');
    let msg;
    try { msg = JSON.parse(raw); } catch { return ws.close(1007, 'bad_json'); }
    const att = ws.deserializeAttachment();

    // First message must authenticate (browsers can't set headers on sockets).
    if (!att.authed) {
      if (msg?.type !== 'auth' || typeof msg.token !== 'string' || msg.token.length > 100) return ws.close(4401, 'auth_required');
      const hash = await sha256(msg.token);
      const now = Date.now();
      let ok;
      if (att.role === 'mac') {
        ok = hash === (await this.ctx.storage.get('secretHash'));
      } else {
        const devices = await this.#liveDevices(now);
        ok = Boolean(devices[hash]);
        if (ok && now - (devices[hash].lastSeenAt ?? 0) > LAST_SEEN_RESOLUTION_MS) {
          devices[hash].lastSeenAt = now;
          await this.ctx.storage.put('devices', devices);
        }
      }
      if (!ok) return ws.close(4401, 'unauthorized');
      await this.#touchHome(now);
      if (att.role === 'mac') {
        for (const old of this.#authed('mac')) old.close(4409, 'replaced');
      }
      ws.serializeAttachment({...att, authed: true, tv: null, deviceHash: att.role === 'device' ? hash : null});
      this.#send(ws, {type: 'ready', role: att.role, ...(att.role === 'device' ? {mac: this.#macStatus().mac, tv: this.#macStatus().tv} : {})});
      if (att.role === 'mac') this.#broadcastStatus();
      return;
    }

    if (att.role === 'device') {
      if (msg.type !== 'cmd') return;
      const id = MSG_ID.test(msg.id ?? '') ? msg.id : null;
      if (!id) return;
      if (!isCommand(msg.command)) return this.#send(ws, {type: 'res', id, ok: false, error: 'unknown_command'});
      const [mac] = this.#authed('mac');
      // Never queue: a backlog would keep moving the TV after the wearer stops.
      if (!mac) return this.#send(ws, {type: 'res', id, ok: false, error: 'mac_offline'});
      this.#send(mac, {type: 'cmd', id, command: msg.command, from: att.sid, relayAt: Date.now()});
      return;
    }

    // Receiver messages.
    if (msg.type === 'res' && typeof msg.from === 'string' && MSG_ID.test(msg.id ?? '')) {
      const [device] = this.ctx.getWebSockets(msg.from);
      if (device) {
        this.#send(device, {
          type: 'res',
          id: msg.id,
          ok: msg.ok === true,
          ...(typeof msg.latencyMs === 'number' ? {latencyMs: Math.round(msg.latencyMs)} : {}),
          ...(typeof msg.error === 'string' ? {error: msg.error.slice(0, 40)} : {}),
        });
      }
    } else if (msg.type === 'status') {
      const tv = {
        state: typeof msg.tv?.state === 'string' ? msg.tv.state.slice(0, 20) : 'unknown',
        model: typeof msg.tv?.model === 'string' ? msg.tv.model.slice(0, 40) : null,
      };
      ws.serializeAttachment({...att, tv});
      this.#broadcastStatus();
    }
  }

  async webSocketClose(ws, code, reason) {
    try { ws.close(code === 1005 ? 1000 : code, reason); } catch { /* already closed */ }
    const att = ws.deserializeAttachment();
    if (att?.role === 'mac' && att.authed) this.#broadcastStatus();
  }

  async webSocketError(ws) {
    const att = ws.deserializeAttachment();
    if (att?.role === 'mac' && att.authed) this.#broadcastStatus();
  }
}
