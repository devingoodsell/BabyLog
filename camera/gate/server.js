/*
 * Baby Log camera auth gate.
 *
 * Sits in front of go2rtc. Every request must carry a short-lived token (?t=...)
 * that was minted by the Baby Log Apps Script for an ADMIN device only. The gate
 * verifies the token's HMAC signature and expiry, serves the zoomable player at "/",
 * and transparently proxies everything else (including the /api/ws WebSocket that
 * carries the WebRTC signalling) to go2rtc. go2rtc itself is never exposed.
 *
 * No external dependencies: Node standard library only.
 *
 * Env:
 *   CAMERA_SECRET   required. The same secret stored in the Apps Script property CAMERA_SECRET.
 *   GO2RTC_ORIGIN   default http://127.0.0.1:1984
 *   STREAM_NAME     default nanit  (the go2rtc stream key)
 *   PORT            default 8099
 */

'use strict';

const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const SECRET = process.env.CAMERA_SECRET || '';
const ORIGIN = new URL(process.env.GO2RTC_ORIGIN || 'http://127.0.0.1:1984');
const STREAM = process.env.STREAM_NAME || 'nanit';
const PORT = Number(process.env.PORT || 8099);
// go2rtc rejects a WebSocket whose Origin != its own host (CSRF guard). The gate authenticates every
// request, so we present go2rtc a same-origin header when proxying.
const ORIGIN_HDR = ORIGIN.protocol + '//' + ORIGIN.host;

if (!SECRET || SECRET.length < 32) {
  console.error('CAMERA_SECRET is missing or too short (need >= 32 chars). Refusing to start.');
  process.exit(1);
}

const PLAYER = fs.readFileSync(path.join(__dirname, 'player.html'), 'utf8');

/* -------- token verification (mirrors the Apps Script signer) -------- */

function b64urlToBuf(s) {
  s = String(s || '').replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return Buffer.from(s, 'base64');
}

function sign(payloadB64) {
  return crypto.createHmac('sha256', SECRET).update(payloadB64).digest();
}

// Returns true only for a well-formed, correctly-signed, unexpired token.
function verify(token) {
  if (!token || typeof token !== 'string') return false;
  const dot = token.indexOf('.');
  if (dot <= 0) return false;
  const payloadB64 = token.slice(0, dot);
  const sigBuf = b64urlToBuf(token.slice(dot + 1));
  const expected = sign(payloadB64);
  if (sigBuf.length !== expected.length) return false;
  if (!crypto.timingSafeEqual(sigBuf, expected)) return false;
  let payload;
  try { payload = JSON.parse(b64urlToBuf(payloadB64).toString('utf8')); }
  catch (e) { return false; }
  if (!payload || typeof payload.exp !== 'number') return false;
  if (Date.now() / 1000 > payload.exp) return false;
  return true;
}

function tokenFromUrl(reqUrl) {
  const q = reqUrl.indexOf('?');
  if (q === -1) return '';
  return new URLSearchParams(reqUrl.slice(q + 1)).get('t') || '';
}

/* -------- server -------- */

function servePlayer(res) {
  const body = PLAYER.replace(/\{\{STREAM\}\}/g, JSON.stringify(STREAM));
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff'
  });
  res.end(body);
}

function deny(res) {
  res.writeHead(403, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
  res.end('Forbidden');
}

function proxyHttp(req, res) {
  const opts = {
    protocol: ORIGIN.protocol,
    hostname: ORIGIN.hostname,
    port: ORIGIN.port,
    method: req.method,
    path: req.url,
    headers: Object.assign({}, req.headers, { host: ORIGIN.host, origin: ORIGIN_HDR })
  };
  const up = http.request(opts, r => {
    res.writeHead(r.statusCode || 502, r.headers);
    r.pipe(res);
  });
  up.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end('Upstream error'); });
  req.pipe(up);
}

const server = http.createServer((req, res) => {
  const pathname = req.url.split('?')[0];

  if (pathname === '/healthz') { res.writeHead(200); return res.end('ok'); }

  if (!verify(tokenFromUrl(req.url))) return deny(res);

  if (pathname === '/' || pathname === '/index.html' || pathname === '/player.html') {
    return servePlayer(res);
  }
  return proxyHttp(req, res);
});

// WebSocket (and any other upgrade) proxying for go2rtc /api/ws signalling.
server.on('upgrade', (req, socket, head) => {
  if (!verify(tokenFromUrl(req.url))) {
    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
    return socket.destroy();
  }
  const opts = {
    hostname: ORIGIN.hostname,
    port: ORIGIN.port,
    method: req.method,
    path: req.url,
    headers: Object.assign({}, req.headers, { host: ORIGIN.host, origin: ORIGIN_HDR })
  };
  const up = http.request(opts);
  up.on('upgrade', (upRes, upSocket, upHead) => {
    const lines = ['HTTP/1.1 101 Switching Protocols'];
    for (const [k, v] of Object.entries(upRes.headers)) lines.push(`${k}: ${v}`);
    socket.write(lines.join('\r\n') + '\r\n\r\n');
    if (upHead && upHead.length) socket.write(upHead);
    if (head && head.length) upSocket.write(head);
    upSocket.pipe(socket);
    socket.pipe(upSocket);
    const bye = () => { try { upSocket.destroy(); } catch (e) {} try { socket.destroy(); } catch (e) {} };
    upSocket.on('error', bye); socket.on('error', bye);
    upSocket.on('close', bye); socket.on('close', bye);
  });
  up.on('error', () => socket.destroy());
  up.end();
});

server.listen(PORT, () => {
  console.log(`camera gate listening on :${PORT} -> ${ORIGIN.href} (stream "${STREAM}")`);
});
