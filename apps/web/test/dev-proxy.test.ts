// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

test('built frontend proxy preserves cookie/Origin, streams SSE, serves PDF worker JS and upgrades WSS', { timeout: 15000 }, async () => {
  const sockets = new Set<Socket>();
  const upstream = http.createServer((request, response) => {
    if (request.url === '/api/v1/auth/session') {
      response.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'aimo_session=test-fixture; HttpOnly; SameSite=Strict' });
      response.end(JSON.stringify({ cookie: request.headers.cookie, origin: request.headers.origin })); return;
    }
    if (request.url === '/api/v1/events') { response.writeHead(200, { 'content-type': 'text/event-stream' }); response.write('data: {"fixture":true}\n\n'); setTimeout(() => response.end(), 15); return; }
    response.writeHead(404); response.end();
  });
  upstream.on('connection', (socket) => { sockets.add(socket); socket.on('error', () => undefined); socket.on('close', () => sockets.delete(socket)); });
  upstream.on('upgrade', (request, socket) => {
    const accept = createHash('sha1').update(String(request.headers['sec-websocket-key']) + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.write(Buffer.from([0x81, 5, ...Buffer.from('ready')]));
    socket.on('data', (data: Buffer) => { if ((data[0]! & 15) === 8) socket.end(Buffer.from([0x88, 0])); });
  });
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
  const reservation = http.createServer(); reservation.listen(0, '127.0.0.1'); await once(reservation, 'listening');
  const webPort = (reservation.address() as AddressInfo).port; await new Promise<void>((resolve) => reservation.close(() => resolve()));
  const origin = `http://127.0.0.1:${webPort}`;
  const child = spawn(process.execPath, [fileURLToPath(new URL('../dev.mjs', import.meta.url))], { env: { ...process.env, AIMO_WEB_PORT: String(webPort), AIMO_CLOUD_URL: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}` }, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    await once(child.stdout!, 'data');
    const index = await fetch(origin + '/'); assert.equal(index.status, 200); assert.match(await index.text(), /AiMo/);
    const worker = await fetch(origin + '/pdf/pdf.worker.min.mjs'); assert.match(worker.headers.get('content-type')!, /javascript/); await worker.body!.cancel();
    const auth = await fetch(origin + '/api/v1/auth/session', { headers: { Cookie: 'aimo_session=fixture', Origin: origin } });
    assert.match(auth.headers.get('set-cookie')!, /HttpOnly/); assert.deepEqual(await auth.json(), { cookie: 'aimo_session=fixture', origin });
    const events = await fetch(origin + '/api/v1/events'); assert.match(events.headers.get('content-type')!, /event-stream/); assert.match(await events.text(), /fixture/);
    const websocket = new WebSocket(origin.replace('http:', 'ws:') + '/connector/v1/channel');
    const data = await new Promise((resolve, reject) => { websocket.addEventListener('message', (event) => resolve(event.data), { once: true }); websocket.addEventListener('error', reject, { once: true }); });
    assert.equal(data, 'ready');
    const closed = new Promise<void>((resolve) => websocket.addEventListener('close', () => resolve(), { once: true })); websocket.close(); await closed;
  } finally {
    child.kill('SIGTERM'); for (const socket of sockets) socket.destroy(); upstream.close();
  }
});
