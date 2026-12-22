// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertContract, parseJson } from '@aimo/contracts/executor';
import type { Artifact } from '@aimo/contracts/executor';
import { CloudArtifacts, contentHash } from '../src/artifacts.js';
import { ConnectorEngine } from '../src/engine.js';
import { RouterAdapter } from '../src/router.js';
import type { RouterPort } from '../src/router.js';
import { RouterClient } from '../src/generated/router-client.js';
import { ArtifactHttpFixture } from './round2-artifact-server.js';
import { LocalRouterFixture, selector, within } from './round2-support.js';
import { deferred, harness, submit, success } from './helpers.js';

/** Real bounded HTTP input streams; metadata and tickets use the shared production contract. */
class StalledInputFixture {
  readonly bytes = Buffer.alloc(8 * 1024 * 1024, 37);
  readonly token = 'fixture-input-device-credential';
  readonly failures: unknown[] = [];
  readonly states = new Map(['cancelled-input', 'healthy-input'].map(artifactId => [artifactId, { started: deferred<void>(), release: deferred<void>(), completed: false, downloads: 0 }]));
  readonly server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url!, this.baseUrl);
      const artifactPath = /^\/api\/v1\/artifacts\/([^/]+)(\/download-ticket)?$/.exec(url.pathname);
      if (artifactPath) {
        const artifactId = artifactPath[1]!; assert.ok(this.states.has(artifactId));
        assert.equal(request.headers.authorization, 'Bearer ' + this.token);
        const artifact: Artifact = { artifactId, version: 1, projectId: 'project-one', name: artifactId + '.gh', origin: 'uploaded', mediaType: 'application/octet-stream', kind: 'file', size: this.bytes.length, contentHash: contentHash(this.bytes), availability: 'available', previewRefs: [], parentRefs: [], uploadedBy: 'fixture-user', createdAt: new Date().toISOString() };
        let value: unknown;
        if (artifactPath[2]) {
          assert.equal(request.method, 'POST');
          const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk));
          assert.deepEqual(parseJson(Buffer.concat(chunks).toString('utf8')), { version: 1, purpose: 'execution_input' });
          value = assertContract('DownloadTicket', { artifactRef: { artifactId, version: 1 }, downloadUrl: '/api/v1/artifact-content/' + artifactId, expiresAt: new Date(Date.now() + 60_000).toISOString(), size: artifact.size, contentHash: artifact.contentHash });
        } else { assert.equal(request.method, 'GET'); assert.equal(url.searchParams.get('version'), '1'); value = assertContract('Artifact', artifact); }
        response.writeHead(200, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(value)); return;
      }
      const content = /^\/api\/v1\/artifact-content\/([^/]+)$/.exec(url.pathname);
      assert.ok(content); const state = this.states.get(content[1]!)!; assert.ok(state);
      assert.equal(request.method, 'GET'); assert.equal(request.headers.authorization, undefined);
      state.downloads++;
      response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': this.bytes.length });
      response.write(this.bytes.subarray(0, 65536)); state.started.resolve();
      await state.release.promise;
      if (!response.destroyed) { state.completed = true; response.end(this.bytes.subarray(65536)); }
    })().catch(error => {
      this.failures.push(error);
      if (response.headersSent) response.destroy(); else { response.writeHead(500); response.end('Input fixture failure'); }
    });
  });
  baseUrl = '';
  readonly fetcher: typeof fetch = (input, init) => {
    const url = new URL(String(input)); assert.equal(url.origin, 'https://input.fixture');
    return fetch(this.baseUrl + url.pathname + url.search, init);
  };
  async start(): Promise<void> {
    await new Promise<void>(resolve => this.server.listen(0, '127.0.0.1', resolve));
    const address = this.server.address(); assert.ok(address && typeof address !== 'string'); this.baseUrl = 'http://127.0.0.1:' + address.port;
  }
  async close(): Promise<void> {
    for (const state of this.states.values()) state.release.resolve();
    this.server.closeAllConnections(); await new Promise<void>(resolve => this.server.close(() => resolve()));
  }
}

/** Router discovery and effects are explicit fixtures; production preparation and dispatch remain exercised. */
class InputRouterFixture implements RouterPort {
  readonly frames: Record<string, unknown>[] = [];
  readonly cancellations: string[] = [];
  status = async () => ({ State: 'Listening', StartedUtc: '2026-09-06T00:00:00.0000000+00:00' });
  listInstances = async () => [];
  describeCapabilities = async () => ({ CatalogHash: 'input-fixture', Operations: [{ Name: 'gh_read_gh_file', Version: '1.0.0', Scope: 'Host', ParameterSchema: '{"type":"object","additionalProperties":false,"properties":{"FilePath":{"type":"string"}},"required":["FilePath"]}', ResultSchema: '{"type":"object"}' }] });
  execute = async () => { throw new Error('Expected the original framed dispatch'); };
  sequence = async () => { throw new Error('Unexpected Sequence'); };
  compose = async () => { throw new Error('Unexpected Compose'); };
  getRun = async () => { throw new Error('No pending host execution should need querying'); };
  cancelRun = async (runId: string) => { this.cancellations.push(runId); return 'CancelAccepted'; };
  call = async (frame: Record<string, unknown>) => {
    this.frames.push(frame);
    const request = (frame.execute as { run: Record<string, unknown> }).run;
    return { V: 3, Kind: 'Result', RequestId: frame.requestId, Execution: success(String(request.runId)) };
  };
}

test('an 8 MiB HTTP input stall cannot delay cancellation or cancel a different execution', { timeout: 15_000 }, async () => {
  const h = harness(); const http = new StalledInputFixture(); await http.start();
  const router = new InputRouterFixture();
  const artifacts = new CloudArtifacts('https://input.fixture', http.token, join(h.directory, 'workspace'), h.journal, 64 * 1024 * 1024, http.fetcher);
  const engine = new ConnectorEngine('device-one', h.journal, new RouterAdapter('device-one', router, artifacts));
  const cancelled = http.states.get('cancelled-input')!; const healthy = http.states.get('healthy-input')!;
  try {
    const operation = { kind: 'operation' as const, name: 'gh_read_gh_file', version: '1.0.0', parameters: { FilePath: '' } };
    const one = await submit({ operationOrCode: operation, inputBindings: [{ artifactRef: { artifactId: 'cancelled-input', version: 1 }, slot: { kind: 'parameter', pointer: '/FilePath' } }] });
    const two = await submit({ runId: 'healthy-run', conversationId: 'healthy-conversation', operationOrCode: operation, inputBindings: [{ artifactRef: { artifactId: 'healthy-input', version: 1 }, slot: { kind: 'parameter', pointer: '/FilePath' } }] });
    await engine.submit(one); await engine.submit(two);
    const healthyJob = engine.jobs.get(two.executionId)!;
    await within(Promise.all([cancelled.started.promise, healthy.started.promise]), 4000);
    assert.equal(router.frames.length, 0); assert.equal(cancelled.completed, false); assert.equal(healthy.completed, false);
    const ack = await within(engine.cancel(one.executionId), 1000);
    assert.equal(ack.executionId, one.executionId); assert.equal(ack.disposition, 'suppressed'); assert.equal(ack.cancelState, 'acknowledged');
    assert.equal(cancelled.completed, false); assert.equal(engine.jobs.has(one.executionId), true);
    const suppressed = h.journal.get(one.executionId)!;
    assert.equal(suppressed.snapshot.outcome, 'cancelled'); assert.equal(suppressed.snapshot.dispatchState, 'suppressed');
    assert.equal(suppressed.result!.sourceEvidence, 'not_dispatched'); assert.equal(suppressed.prepared, null);
    assert.equal(h.journal.get(two.executionId)!.snapshot.cancelState, 'none'); assert.equal(healthy.completed, false);
    assert.deepEqual(router.cancellations, [], 'Pre-dispatch cancellation must not send a host-wide cancellation');
    healthy.release.resolve(); await within(healthyJob, 5000);
    assert.equal(cancelled.completed, false); assert.equal(router.frames.length, 1);
    const dispatched = (router.frames[0]!.execute as { run: Record<string, unknown> }).run;
    assert.equal(dispatched.runId, h.journal.get(two.executionId)!.snapshot.routerRunId);
    assert.deepEqual(readFileSync(String((dispatched.parameters as Record<string, unknown>).FilePath)), http.bytes);
    assert.equal(h.journal.get(two.executionId)!.snapshot.outcome, 'succeeded');
    cancelled.release.resolve(); await within(engine.drain(), 5000);
    assert.equal(h.journal.get(one.executionId)!.snapshot.dispatchState, 'suppressed');
    assert.equal(h.journal.get(one.executionId)!.prepared, null); assert.equal(router.frames.length, 1);
    await engine.submit(one); await engine.query(one.executionId); await engine.drain();
    assert.equal(cancelled.downloads, 1); assert.equal(healthy.downloads, 1); assert.equal(router.frames.length, 1);
    assert.deepEqual(router.cancellations, []); assert.deepEqual(http.failures, []);
  } finally {
    cancelled.release.resolve(); healthy.release.resolve();
    await within(engine.drain(), 5000).catch(() => undefined);
    await http.close(); h.close();
  }
});

test('Compose with a missing output file keeps its host outcome and uploads after file recovery without replay', { timeout: 15_000 }, async () => {
  const h = harness(); const wire = await new LocalRouterFixture().start(); const http = await new ArtifactHttpFixture().start();
  try {
    const workspace = join(h.directory, 'workspace');
    const artifacts = new CloudArtifacts('https://artifact.fixture', http.token, workspace, h.journal, 64 * 1024 * 1024, http.fetcher);
    const engine = new ConnectorEngine('device-one', h.journal, new RouterAdapter('device-one', new RouterClient(undefined, wire.path), artifacts));
    const code = 'public void Run() { Print("原成果恢复"); }\n';
    let outputPath = '';
    wire.resultFactory = (_verb, request) => {
      const outputDirectory = join(workspace, String(request.runId)); mkdirSync(outputDirectory, { recursive: true });
      outputPath = join(outputDirectory, 'restored-component.cs');
      return { Ok: true, DisplayLabel: 'Recovered output', OutputPath: outputPath, Code: code, Report: null, WireApplyReport: null, Target: null };
    };
    const input = await submit({ target: selector, operationOrCode: { kind: 'compose', action: 'ComponentScaffold', spec: { displayLabel: 'Recovered output', summary: 'Original response references a temporarily missing managed file.' } } });
    await engine.submit(input); await within(engine.drain(), 4000);
    const incomplete = h.journal.get(input.executionId)!;
    assert.equal(incomplete.snapshot.outcome, 'succeeded'); assert.equal(incomplete.snapshot.resultCompleteness, 'incomplete');
    assert.equal(incomplete.result!.sourceEvidence, 'router_response'); assert.ok(incomplete.snapshot.error);
    assert.deepEqual(incomplete.raw, wire.lastResult); assert.equal(wire.executions, 1); assert.equal(http.records.size, 0);
    writeFileSync(outputPath, code, { mode: 0o600 });
    await within(engine.query(input.executionId), 5000);
    const recovered = h.journal.get(input.executionId)!;
    assert.equal(recovered.snapshot.outcome, 'succeeded'); assert.equal(recovered.snapshot.resultCompleteness, 'complete');
    assert.equal(recovered.snapshot.error, undefined); assert.equal(wire.executions, 1); assert.equal(wire.queries, 0);
    assert.deepEqual(recovered.raw, incomplete.raw); assert.deepEqual(recovered.rawFrame, incomplete.rawFrame);
    const uploads = [...http.records.values()]; assert.equal(uploads.length, 3);
    assert.equal(uploads.find(item => item.request.name === 'restored-component.cs')!.bytes!.toString('utf8'), code);
    for (const upload of uploads) { assert.equal(upload.completed!.artifact.sourceExecutionId, input.executionId); assert.equal(upload.completed!.artifact.contentHash, contentHash(upload.bytes!)); }
    const puts = http.puts; await engine.query(input.executionId); await engine.submit(input); await engine.drain();
    assert.equal(http.puts, puts); assert.equal(wire.executions, 1); assert.equal(wire.queries, 0);
  } finally { await http.close(); await wire.close(); h.close(); }
});
