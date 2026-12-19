import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { BIND_HOST } from './config.js';
import { publicCommandList } from './commands.js';

const MAX_BODY_BYTES = 1024;
const STATIC_FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/js/main.js': ['js/main.js', 'text/javascript; charset=utf-8'],
  '/js/remote-client.js': ['js/remote-client.js', 'text/javascript; charset=utf-8'],
  '/js/input/keyboard.js': ['js/input/keyboard.js', 'text/javascript; charset=utf-8'],
  '/js/input/buttons.js': ['js/input/buttons.js', 'text/javascript; charset=utf-8'],
};

const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

function loadStatic(publicDir) {
  const files = new Map();
  for (const [urlPath, [rel, type]] of Object.entries(STATIC_FILES)) {
    files.set(urlPath, { body: fs.readFileSync(path.join(publicDir, rel)), type });
  }
  return files;
}

function send(res, status, body, type = 'application/json; charset=utf-8') {
  const payload = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(payload);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size <= MAX_BODY_BYTES) chunks.push(chunk);
    });
    req.on('end', () => {
      if (size > MAX_BODY_BYTES) return reject(Object.assign(new Error('Body too large'), { status: 413 }));
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Invalid JSON'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

export function createHttpServer({ port, dispatcher, target, publicDir, log = () => {} }) {
  const files = loadStatic(publicDir);
  let allowedHosts = new Set();

  const server = http.createServer({ noDelay: true, keepAliveTimeout: 60_000 }, async (req, res) => {
    // DNS-rebinding guard: only answer requests addressed to loopback by name.
    if (!allowedHosts.has(req.headers.host)) return send(res, 403, { error: 'forbidden_host' });
    const url = new URL(req.url, 'http://localhost');

    // Cross-site guard for the API: only this page may call it. Opening the
    // page itself from a link or bookmark is fine.
    if (url.pathname.startsWith('/api/')) {
      const origin = req.headers.origin;
      if (origin && !allowedHosts.has(origin.replace(/^http:\/\//, ''))) return send(res, 403, { error: 'forbidden_origin' });
      const site = req.headers['sec-fetch-site'];
      if (site && site !== 'same-origin' && site !== 'none') return send(res, 403, { error: 'forbidden_origin' });
    }

    if (url.pathname === '/api/command') {
      if (req.method !== 'POST') return send(res, 405, { error: 'method_not_allowed' });
      // Requiring JSON forces a CORS preflight for any cross-origin page,
      // which this server never answers.
      if (!/^application\/json\b/.test(req.headers['content-type'] || '')) {
        return send(res, 415, { error: 'unsupported_media_type' });
      }
      let body;
      try {
        body = await readJson(req);
      } catch (err) {
        res.setHeader('Connection', 'close');
        return send(res, err.status || 400, { error: 'bad_request', message: err.message });
      }
      const { command, requestId, source } = body ?? {};
      const result = await dispatcher.dispatch({
        command,
        requestId,
        source: typeof source === 'string' ? source.slice(0, 24) : 'unknown',
      });
      return send(res, result.status, result);
    }

    if (url.pathname === '/api/status') {
      if (req.method !== 'GET') return send(res, 405, { error: 'method_not_allowed' });
      return send(res, 200, {
        target: target.status(),
        dispatch: dispatcher.status(),
        commands: publicCommandList(),
      });
    }

    const file = req.method === 'GET' && files.get(url.pathname);
    if (file) return send(res, 200, file.body, file.type);
    return send(res, 404, { error: 'not_found' });
  });

  return {
    server,
    listen() {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, BIND_HOST, () => {
          const actual = server.address().port;
          allowedHosts = new Set([`127.0.0.1:${actual}`, `localhost:${actual}`]);
          log(`Listening on http://${BIND_HOST}:${actual}`);
          resolve(actual);
        });
      });
    },
    close() {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}
