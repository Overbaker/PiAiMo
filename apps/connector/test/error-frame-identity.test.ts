// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ConnectorEngine } from '../src/engine.js';
import { RouterAdapter } from '../src/router.js';
import { RouterClient, RouterError } from '../src/generated/router-client.js';
import { FakeArtifacts, harness, submit, success } from './helpers.js';
import { within } from './round2-support.js';

async function errorPeer(identity: 'matching' | 'other' | 'missing' | 'uppercase', code: string) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-error-identity-'));
  const path = process.platform === 'win32' ? '\\\\.\\pipe\\aimo-error-' + randomUUID() : join(directory, 'router.sock');
  const requests: Record<string, unknown>[] = [];
  const replies: Record<string, unknown>[] = [];
  const server = createServer(socket => {
    let buffer = Buffer.alloc(0); let answered = false;
    socket.on('error', () => undefined);
    socket.on('data', bytes => {
      buffer = Buffer.concat([buffer, bytes]);
      if (answered || buffer.length < 4 || buffer.length < buffer.readUInt32LE(0) + 4) return;
      answered = true;
      const request = JSON.parse(buffer.subarray(4, buffer.readUInt32LE(0) + 4).toString()) as Record<string, unknown>;
      requests.push(request);
      const reply = request.verb === 'GetRun'
        ? { V: 3, Kind: 'Result', RequestId: request.requestId, Run: { RunId: request.runId, State: 'Terminal', Report: success(String(request.runId)) } }
        : { V: 3, Kind: 'Error', ...(identity === 'missing' ? {} : { RequestId: identity === 'other' ? randomUUID() : identity === 'uppercase' ? String(request.requestId).toUpperCase() : request.requestId }), Code: code, Detail: 'Admission reply fixture.' };
      replies.push(reply);
      const body = Buffer.from(JSON.stringify(reply)); const prefix = Buffer.alloc(4); prefix.writeUInt32LE(body.length);
      socket.end(Buffer.concat([prefix, body]));
    });
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(path, resolve); });
  return { path, requests, replies, async close() { await new Promise<void>(resolve => server.close(() => resolve())); rmSync(directory, { recursive: true, force: true }); } };
}

for (const code of ['ProtocolVersionUnsupported', 'UnauthorizedClient', 'UnknownRequest', 'RouterBusy', 'RouterStopping']) {
  for (const identity of ['other', 'missing'] as const) test(`${code} with ${identity} RequestId remains unknown and recovers only the original run`, async () => {
    const peer = await errorPeer(identity, code); const h = harness();
    try {
      const adapter = new RouterAdapter('device-one', new RouterClient(undefined, peer.path), new FakeArtifacts());
      const engine = new ConnectorEngine('device-one', h.journal, {
        prepare: h.adapter.prepare.bind(h.adapter), dispatch: adapter.dispatch.bind(adapter), discover: adapter.discover.bind(adapter), artifacts: adapter.artifacts,
        router: { getRun: adapter.router.getRun.bind(adapter.router), cancelRun: adapter.router.cancelRun.bind(adapter.router) },
      });
      const input = await submit(); await engine.submit(input); await within(engine.drain());
      const row = h.journal.get(input.executionId)!;
      assert.equal(row.result!.sourceEvidence, 'unresolved');
      assert.equal(row.snapshot.outcome, 'unknown');
      assert.equal(row.snapshot.error!.code, 'execution_unresolved');
      assert.equal(row.raw!.code, 'InvalidResponse');
      assert.deepEqual(row.rawFrame, peer.replies[0]);
      await engine.submit(input); await within(engine.drain());
      assert.equal(peer.requests.length, 1, 'an unrelated admission reply never authorizes a replay');
      await within(engine.query(input.executionId));
      const recovered = h.journal.get(input.executionId)!;
      assert.equal(recovered.result!.sourceEvidence, 'router_query');
      assert.equal(recovered.snapshot.outcome, 'succeeded');
      assert.equal(recovered.snapshot.resultCompleteness, 'incomplete');
      assert.deepEqual(recovered.rawFrame, peer.replies[0], 'keep rejected original evidence after recovery');
      assert.equal(peer.requests[1]!.runId, row.snapshot.routerRunId);
      assert.deepEqual(peer.requests.map(request => request.verb), ['Execute', 'GetRun']);
    } finally { h.close(); await peer.close(); }
  });
}

for (const identity of ['matching', 'uppercase'] as const) test(`correlated ${identity} Error keeps its stable code and original response`, async () => {
  const peer = await errorPeer(identity, 'RouterBusy');
  try {
    await assert.rejects(new RouterClient(undefined, peer.path).status(), error => {
      assert.ok(error instanceof RouterError);
      assert.equal(error.code, 'RouterBusy');
      assert.deepEqual(error.response, peer.replies[0]);
      return true;
    });
  } finally { await peer.close(); }
});
