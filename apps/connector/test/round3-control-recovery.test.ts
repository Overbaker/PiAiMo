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
import { RouterClient } from '../src/generated/router-client.js';
import { LocalRouterFixture, within } from './round2-support.js';
import { FakeArtifacts, harness, submit, success } from './helpers.js';

/** Isolated wire peer that rejects a request before invoking any execution implementation. */
async function withReply(answer: (request: Record<string, unknown>) => Record<string, unknown>, run: (path: string, requests: Record<string, unknown>[]) => Promise<void>): Promise<void> {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-control-reply-'));
  const path = process.platform === 'win32' ? '\\\\.\\pipe\\aimo-control-' + randomUUID() : join(directory, 'router.sock');
  const requests: Record<string, unknown>[] = [];
  const server = createServer(socket => {
    let buffer = Buffer.alloc(0); let answered = false;
    socket.on('data', bytes => {
      buffer = Buffer.concat([buffer, bytes]);
      if (answered || buffer.length < 4 || buffer.length < buffer.readUInt32LE(0) + 4) return;
      answered = true;
      const request = JSON.parse(buffer.subarray(4, buffer.readUInt32LE(0) + 4).toString()) as Record<string, unknown>;
      requests.push(request);
      const body = Buffer.from(JSON.stringify(answer(request))); const prefix = Buffer.alloc(4); prefix.writeUInt32LE(body.length);
      socket.end(Buffer.concat([prefix, body]));
    });
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(path, resolve); });
  try { await run(path, requests); }
  finally { await new Promise<void>(resolve => server.close(() => resolve())); rmSync(directory, { recursive: true, force: true }); }
}

for (const code of ['ProtocolVersionUnsupported', 'UnauthorizedClient', 'UnknownRequest', 'RouterBusy', 'RouterStopping']) test(`wire admission Error ${code} remains an explicit rejection and never replays`, async () => {
  await withReply(request => ({ V: 3, Kind: 'Error', RequestId: request.requestId, Code: code, Detail: 'Fixture admission rejected.' }), async (path, requests) => {
    const h = harness();
    try {
      const adapter = new RouterAdapter('device-one', new RouterClient(undefined, path), new FakeArtifacts());
      const engine = new ConnectorEngine('device-one', h.journal, { prepare: h.adapter.prepare.bind(h.adapter), dispatch: adapter.dispatch.bind(adapter), discover: adapter.discover.bind(adapter), router: adapter.router, artifacts: adapter.artifacts });
      const input = await submit(); await engine.submit(input); await within(engine.drain());
      const row = h.journal.get(input.executionId)!;
      assert.equal(row.result!.sourceEvidence, 'not_dispatched'); assert.equal(row.snapshot.outcome, 'failed');
      assert.equal(row.snapshot.error!.code, code); assert.equal(row.snapshot.resultCompleteness, 'complete');
      assert.equal(row.raw!.code, code);
      await engine.submit(input); await engine.query(input.executionId); await engine.drain();
      assert.equal(requests.length, 1);
    } finally { h.close(); }
  });
});

test('a reply in an unsupported wire version cannot prove execution rejection or success', async () => {
  await withReply(request => ({ V: 2, Kind: 'Error', RequestId: request.requestId, Code: 'ProtocolVersionUnsupported', Detail: 'Untrusted response protocol.' }), async (path, requests) => {
    const h = harness();
    try {
      const adapter = new RouterAdapter('device-one', new RouterClient(undefined, path), new FakeArtifacts());
      const engine = new ConnectorEngine('device-one', h.journal, { prepare: h.adapter.prepare.bind(h.adapter), dispatch: adapter.dispatch.bind(adapter), discover: adapter.discover.bind(adapter), router: adapter.router, artifacts: adapter.artifacts });
      const input = await submit(); await engine.submit(input); await within(engine.drain());
      const row = h.journal.get(input.executionId)!;
      assert.equal(row.result!.sourceEvidence, 'unresolved'); assert.equal(row.snapshot.outcome, 'unknown');
      await engine.submit(input); await engine.drain(); assert.equal(requests.length, 1);
    } finally { h.close(); }
  });
});

for (const code of ['RunAlreadyTerminal', 'RunNotFound']) test(`CancelRun ${code} does not invent a host terminal or release the target`, async () => {
  const wire = await new LocalRouterFixture().start(); const h = harness();
  try {
    wire.cancelCode = code;
    const engine = new ConnectorEngine('device-one', h.journal, new RouterAdapter('device-one', new RouterClient(undefined, wire.path), new FakeArtifacts()));
    const input = await submit(); const row = h.journal.reserve(input).row;
    h.journal.beginDispatch(input.executionId, { verb: 'Execute', request: { runId: row.snapshot.routerRunId } }, Date.now());
    const ack = await within(engine.cancel(input.executionId));
    assert.equal(ack.disposition, code === 'RunAlreadyTerminal' ? 'already_terminal' : 'not_found');
    assert.equal(ack.cancelState, code === 'RunAlreadyTerminal' ? 'acknowledged' : 'requested');
    assert.equal(h.journal.get(input.executionId)!.snapshot.outcome, 'unknown');
    assert.equal(h.journal.get(input.executionId)!.snapshot.targetObservation.state, 'unknown');
    assert.equal((await wire.cancelReceived.promise).runId, row.snapshot.routerRunId);
    if (code === 'RunAlreadyTerminal') wire.queryFactory = runId => ({ RunId: runId, State: 'Terminal', Report: success(runId) });
    await engine.query(input.executionId);
    assert.equal(h.journal.get(input.executionId)!.snapshot.outcome, code === 'RunAlreadyTerminal' ? 'succeeded' : 'unknown');
    await engine.submit(input); await engine.drain(); assert.equal(wire.executions, 0);
  } finally { h.close(); await wire.close(); }
});

for (const scenario of ['same-process', 'restart-during-query', 'status-unavailable', 'legacy-no-baseline', 'legacy-restart-during-query']) test(`original-run recovery: ${scenario}`, async () => {
  const wire = await new LocalRouterFixture().start(); const h = harness();
  try {
    const input = await submit(); const row = h.journal.reserve(input).row;
    const original = wire.startedUtc;
    h.journal.beginDispatch(input.executionId, { verb: 'Execute', request: { runId: row.snapshot.routerRunId }, ...(!scenario.startsWith('legacy') ? { routerObservation: { startedUtc: original, observedAt: new Date().toISOString() } } : {}) }, Date.now());
    if (scenario === 'status-unavailable') wire.statusFactory = () => { throw new Error('Fixture status transport disconnected.'); };
    wire.queryFactory = runId => {
      if (scenario.includes('restart')) wire.startedUtc = '2026-09-05T00:00:00.1234568+00:00';
      return { RunId: runId, State: 'Terminal', Report: success(runId) };
    };
    const engine = new ConnectorEngine('device-one', h.journal, new RouterAdapter('device-one', new RouterClient(undefined, wire.path), new FakeArtifacts()));
    await within(engine.query(input.executionId));
    const saved = h.journal.get(input.executionId)!;
    const known = scenario === 'same-process' || scenario === 'legacy-no-baseline';
    assert.equal(saved.snapshot.outcome, known ? 'succeeded' : 'unknown');
    assert.equal(saved.result!.sourceEvidence, known ? 'router_query' : 'unresolved');
    if (known) assert.equal(saved.snapshot.resultCompleteness, 'incomplete');
    assert.equal(wire.queries, scenario === 'status-unavailable' ? 0 : 1);
    if (scenario !== 'status-unavailable') assert.equal(saved.lastRouterObservation!.startedUtc, wire.startedUtc);
    if (scenario.startsWith('legacy')) assert.equal(saved.prepared!.routerObservation, undefined);
    await engine.submit(input); await engine.drain(); assert.equal(wire.executions, 0);
  } finally { h.close(); await wire.close(); }
});
