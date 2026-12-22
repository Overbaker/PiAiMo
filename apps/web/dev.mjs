// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import http from 'node:http';
import https from 'node:https';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = resolve(fileURLToPath(new URL('./dist/', import.meta.url)));
const upstream = new URL(process.env.AIMO_CLOUD_URL ?? 'http://127.0.0.1:3000');
const port = Number(process.env.AIMO_WEB_PORT ?? 4173);
// The same Content-Security-Policy pi sends (apps/cloud/src/http.ts staticFile; keep the two strings equal), so pitest
// enforces what pi enforces: srcdoc/blob frames inherit it, and a sandboxed frame cannot navigate itself off-origin.
const decoderPath = '/model-decoders/meshopt-worker.js';
const localPolicy = process.env.AIMO_LOCAL_FILE_TRANSFER === '1' ? ' http://127.0.0.1:*' : '';
const contentSecurityPolicy = (pathname) => `default-src 'self'; script-src 'self'${pathname === decoderPath ? " 'wasm-unsafe-eval'" : ''}; worker-src 'self' blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' blob: data:; connect-src 'self'${localPolicy}; object-src 'self' blob:; frame-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'`;
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.map': 'application/json', '.wasm': 'application/wasm' };
const server = http.createServer(async (request, response) => {
  if (request.url?.startsWith('/api/') || request.url?.startsWith('/connector/')) {
    const transport = upstream.protocol === 'https:' ? https : http;
    const headers = { ...request.headers, host: upstream.host };
    if (headers.origin && process.env.AIMO_UPSTREAM_ORIGIN) headers.origin = process.env.AIMO_UPSTREAM_ORIGIN;
    if (headers.referer && process.env.AIMO_UPSTREAM_ORIGIN) headers.referer = process.env.AIMO_UPSTREAM_ORIGIN;
    const proxy = transport.request(new URL(request.url, upstream), { method: request.method, headers }, (remote) => {
      response.writeHead(remote.statusCode ?? 502, remote.headers);
      remote.pipe(response);
    });
    proxy.on('error', () => { if (!response.headersSent) response.writeHead(502, { 'content-type': 'application/json' }); response.end(JSON.stringify({ code: 'cloud_unavailable', category: 'transport', message: '云端服务暂不可连接。', retryPolicy: 'retry_same_request', traceId: 'web.proxy' })); });
    request.pipe(proxy);
    response.on('close', () => proxy.destroy());
    return;
  }
  try {
    const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);
    const target = resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname));
    if (target !== root && !target.startsWith(root + sep)) { response.writeHead(403); response.end(); return; }
    const bytes = await readFile(target);
    response.writeHead(200, { 'content-type': types[extname(target)] ?? 'application/octet-stream', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin', 'content-security-policy': contentSecurityPolicy(pathname) });
    response.end(bytes);
  } catch { response.writeHead(404); response.end('Not found'); }
});
server.on('upgrade', (request, browserSocket, firstBytes) => {
  if (!request.url?.startsWith('/connector/')) { browserSocket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n'); return; }
  const transport = upstream.protocol === 'https:' ? https : http;
  const proxy = transport.request(new URL(request.url, upstream), { headers: { ...request.headers, host: upstream.host } });
  proxy.on('upgrade', (response, remoteSocket, remoteHead) => {
    const responseHeaders = response.rawHeaders.reduce((lines, value, index, all) => index % 2 ? lines : lines + value + ': ' + all[index + 1] + '\r\n', '');
    browserSocket.write('HTTP/1.1 101 Switching Protocols\r\n' + responseHeaders + '\r\n');
    if (remoteHead.length) browserSocket.write(remoteHead);
    if (firstBytes.length) remoteSocket.write(firstBytes);
    browserSocket.pipe(remoteSocket); remoteSocket.pipe(browserSocket);
    browserSocket.on('error', () => remoteSocket.destroy()); remoteSocket.on('error', () => browserSocket.destroy());
    browserSocket.on('close', () => remoteSocket.destroy()); remoteSocket.on('close', () => browserSocket.destroy());
  });
  proxy.on('response', (response) => { browserSocket.end(`HTTP/1.1 ${response.statusCode ?? 502} Rejected\r\nConnection: close\r\n\r\n`); response.resume(); });
  proxy.on('error', () => browserSocket.destroy());
  proxy.end();
});
server.listen(port, '127.0.0.1', () => console.log(`AiMo workbench: http://127.0.0.1:${port} → ${upstream.origin}`));
