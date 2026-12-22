// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { assertContract, canonicalJson, parseJson, ContractValidationError } from '@aimo/contracts/executor';
import { reportSummary, resultBodyComplete, outputArtifacts } from '../src/reports.js';
import { publicError, ConnectorFailure } from '../src/errors.js';
import { DeviceSession } from '../src/channel.js';
import { Journal } from '../src/journal.js';
import { ConnectorEngine } from '../src/engine.js';
import { RouterError, RouterClient } from '../src/generated/router-client.js';
import { RouterAdapter } from '../src/router.js';
import { harness, submit, success, deferred, FakeArtifacts } from './helpers.js';
import { selector, targetInfo, LocalRouterFixture } from './round2-support.js';

// Reconstructed from ExecutionReport, RhinoExecutor, EffectObservation.Stop,
// PipeServer and RouterExecutionService. Object events feed hash sets; they are
// not serialized. Neither layers/materials nor brep/mesh/user-string data are in
// a code report. The script returns int count, has two Prints and no captures.
function largeRun(runId: string, count = 7702) {
  return {
    ...success(runId), SchemaVersion: 'aimo.execution/v2', ConversationId: 'conversation-one', Summary: '',
    CompileSucceeded: true, CompilationPhase: 'None', CompileDiagnostics: [],
    ResultType: 'int', ResultText: String(count),
    Prints: ['PHOTO-BASED EXTERIOR RECONSTRUCTION. Units meters. Tower 42 x 32 x 168 m estimated. Three volumes, two staggered sky lobbies, central terraces, folded fins, planted podium and red stair. Rear and roof inferred; not a construction model.', `Created objects: ${count}`],
    Effects: {
      CreatedCount: count, CreatedIds: Array.from({ length: Math.min(count, 200) }, () => randomUUID()), CreatedIdsTruncated: count > 200,
      DeletedCount: 0, DeletedIds: [], DeletedIdsTruncated: false,
      ModifiedCount: 0, ModifiedIds: [], ModifiedIdsTruncated: false,
      RolledBack: false, UndoRecordComplete: true,
      ObservedKinds: ['objects.add', 'objects.delete', 'objects.replace', 'objects.attributes'],
      UnobservedKinds: ['layers', 'views'], CountsReliable: true, Attribution: 'document_window', IsEmpty: false,
    },
    UndoInfo: { RunId: runId, Complete: true, Label: `AiMo Skill Run ${runId}` }, Grounding: null,
    TargetInfo: { ...targetInfo(), TargetGeneration: 0, DocumentPath: 'D:\\Private Client\\model.3dm' }, TargetHandle: '',
    InputRequest: null, WindowShown: false,
    Timings: { QueuedUtc: null, StartedUtc: null, FinishedUtc: null, CompileMs: 1500, RunMs: 2700 },
  };
}
async function codeSubmit() {
  return submit({ target: selector, operationOrCode: { kind: 'code', lane: 'CSharpCode', codeArtifactRef: { artifactId: 'tower-code', version: 1 } } });
}
function sessionFor(h: ReturnType<typeof harness>, messages: any[]) {
  const session = new DeviceSession({ credentials: { deviceId: 'device-one', deviceCredential: 'fixture', channelUrl: 'wss://cloud.test', protocolVersion: 'aimo/v1' }, connectorInstanceId: 'fixture', cloudUrl: 'https://cloud.test', engine: h.engine }, text => messages.push(parseJson(text)));
  session.welcome({ schemaVersion: 'aimo/handshake/v1', kind: 'welcome', deviceId: 'device-one', protocolVersion: 'aimo/v1', connectionEpoch: 'epoch', heartbeatIntervalMs: 1000, maxMessageBytes: 4194304, serverTime: new Date().toISOString(), connectorDiagnostics: 1 });
  return session;
}

test('incident is a truncation representation mismatch, not a JSON size limit', async () => {
  const input = await codeSubmit();
  const raw = largeRun(randomUUID());
  assert.ok(Buffer.byteLength(canonicalJson(raw)) < 12_000);
  assert.deepEqual(parseJson(canonicalJson(raw)), raw);
  const normalized = reportSummary(input, raw);
  // Recreate the pre-fix mapping, which copied the host sample unchanged.
  const before = { ...normalized, effects: { ...normalized.effects!, createdIds: raw.Effects.CreatedIds } };
  assertContract('EffectSummary', before.effects); // schema size/UUID checks pass
  assert.throws(() => assertContract('ReportSummary', before), (error: any) => error instanceof ContractValidationError && error.message === 'Effect counts and truncation markers disagree.');
  assert.equal(reportSummary(input, largeRun(randomUUID(), 200)).effects!.createdIds.length, 200);
  assert.equal(reportSummary(input, largeRun(randomUUID(), 201)).effects!.createdIds.length, 0);
});

test('a real v3 socket response preserves request/run identity and delivers the large code result', async () => {
  const wire = await new LocalRouterFixture().start(); const h = harness();
  try {
    wire.resultFactory = (_verb, request) => largeRun(String(request.runId));
    const artifacts = new FakeArtifacts();
    const engine = new ConnectorEngine('device-one', h.journal, new RouterAdapter('device-one', new RouterClient(undefined, wire.path), artifacts));
    const input = await codeSubmit(); await engine.submit(input); await engine.drain();
    const row = h.journal.get(input.executionId)!;
    assert.equal(row.snapshot.resultCompleteness, 'complete'); assert.equal(row.snapshot.outcome, 'succeeded');
    assert.deepEqual(row.raw, wire.lastResult); assert.equal(row.rawFrame!.Kind, 'Result');
    assert.equal(row.rawFrame!.RequestId, row.prepared!.frame!.requestId);
    assert.equal(row.result!.report!.effects!.createdCount, 7702); assert.equal(wire.executions, 1);
  } finally { h.close(); await wire.close(); }
});

for (const count of [7702, 8849]) test(`${count} objects deliver through summary, artifacts, journal, emit and channel`, async () => {
  const h = harness(); const messages: any[] = []; const session = sessionFor(h, messages);
  try {
    h.adapter.dispatch = async prepared => {
      h.adapter.dispatched.push(prepared);
      return { value: largeRun(String(prepared.request.runId), count) };
    };
    const input = await codeSubmit(); await h.engine.submit(input); await h.engine.drain();
    const row = h.journal.get(input.executionId)!;
    assert.equal(resultBodyComplete(input, row.raw!), true);
    assert.equal(row.snapshot.outcome, 'succeeded'); assert.equal(row.snapshot.resultCompleteness, 'complete');
    assert.equal(row.result!.sourceEvidence, 'router_response'); assert.equal(row.snapshot.error, undefined);
    const report = row.result!.report!;
    assert.deepEqual([report.success, report.status, report.code], [true, 'succeeded', '']);
    assert.deepEqual([report.effects!.createdCount, report.effects!.createdIds, report.effects!.createdIdsTruncated], [count, [], true]);
    assert.equal(report.effects!.countsReliable, true);
    assert.equal(report.target!.kind, 'host_selector');
    const output = JSON.parse(h.adapter.artifacts.outputs.find(item => item.key === 'script-result')!.bytes.toString());
    assert.equal(output.resultType, 'int'); assert.equal(output.result, String(count)); assert.equal(output.prints.length, 2); assert.equal(output.printsTruncated, false);
    assert.equal(outputArtifacts(row.raw!, false).length, 1);
    const sent = messages.findLast(item => item.kind === 'execution.result');
    assert.ok(sent, 'emit must actually send a validated result'); assertContract('DeviceEnvelope', sent);
    assert.ok(!JSON.stringify(sent).includes('Private Client'));
    const reopened = new Journal(h.journal.filename, 'test-identity');
    try { assert.deepEqual(reopened.get(input.executionId)!.raw, row.raw); assert.deepEqual(reopened.get(input.executionId)!.result, row.result); }
    finally { reopened.close(); }
  } finally { session.close(); h.close(); }
});

test('raw PNG larger than contracts string/byte limits stays local and delivers as an artifact', async () => {
  const h = harness(); const messages: any[] = []; const session = sessionFor(h, messages);
  try {
    const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(3_200_000)]).toString('base64');
    h.adapter.dispatch = async prepared => ({ value: { ...largeRun(String(prepared.request.runId)), Payload: { PngBase64: png, CaptureValidity: 'valid' } } });
    const input = await codeSubmit(); await h.engine.submit(input); await h.engine.drain();
    const row = h.journal.get(input.executionId)!;
    assert.throws(() => canonicalJson(row.raw), /JSON string exceeds its limit/);
    assert.throws(() => parseJson(JSON.stringify(row.raw)), /message byte limit/);
    assert.equal(row.snapshot.resultCompleteness, 'complete'); assert.equal(row.result!.report!.captureValidity, 'valid');
    assert.equal(h.adapter.artifacts.outputs.filter(item => item.preview).length, 1);
    assert.ok(h.journal.db.prepare('SELECT count(*) AS n FROM execution_payloads').get()!.n as number > 0);
    const reopened = new Journal(h.journal.filename, 'test-identity');
    try { assert.equal((reopened.get(input.executionId)!.raw!.Payload as any).PngBase64, png); }
    finally { reopened.close(); }
    assert.ok(messages.some(item => item.kind === 'execution.result'));
  } finally { session.close(); h.close(); }
});

test('structured results exceeding JSON node limits are artifact data, not channel payloads', async () => {
  const h = harness(); const messages: any[] = []; const session = sessionFor(h, messages);
  try {
    const items = Array.from({ length: 7702 }, () => ({ id: randomUUID(), values: Array.from({ length: 16 }, (_, i) => i) }));
    h.adapter.dispatch = async prepared => ({ value: { ...largeRun(String(prepared.request.runId)), Payload: { Items: items } } });
    const input = await codeSubmit(); await h.engine.submit(input); await h.engine.drain();
    const row = h.journal.get(input.executionId)!;
    assert.throws(() => canonicalJson(row.raw), /structural limit/);
    assert.throws(() => parseJson(JSON.stringify(row.raw)), /structural limit/);
    assert.equal(row.snapshot.resultCompleteness, 'complete');
    assert.equal(JSON.parse(h.adapter.artifacts.outputs.find(item => item.key === 'structured-result')!.bytes.toString()).Items.length, 7702);
    assert.ok(messages.some(item => item.kind === 'execution.result'));
  } finally { session.close(); h.close(); }
});

test('restart recovers the original held large-run answer after Router retention expires', async () => {
  const h = harness();
  try {
    const input = await codeSubmit(); const row = h.journal.reserve(input).row;
    const requestId = randomUUID();
    h.journal.beginDispatch(input.executionId, { verb: 'Execute', request: { runId: row.snapshot.routerRunId }, frame: { v: 3, requestId } }, Date.now());
    h.journal.update(input.executionId, current => {
      current.raw = largeRun(row.snapshot.routerRunId!);
      current.rawFrame = { V: 3, RequestId: requestId, Kind: 'Result', Execution: current.raw };
      current.snapshot.error = publicError(new ContractValidationError('Effect counts and truncation markers disagree.'), input.executionId, { stage: 'result_delivery', dispatched: true });
      current.result = { snapshot: current.snapshot, report: null, sourceEvidence: 'unresolved' };
    });
    const reopened = new Journal(h.journal.filename, 'test-identity');
    try {
      const engine = new ConnectorEngine('device-one', reopened, h.adapter);
      h.adapter.router.getRun = async () => { assert.fail('must not poll an expired Router run'); throw new RouterError('RunNotFound', 'expired'); };
      await engine.recover();
      const recovered = reopened.get(input.executionId)!;
      assert.equal(recovered.snapshot.outcome, 'succeeded'); assert.equal(recovered.snapshot.resultCompleteness, 'complete');
      assert.equal(recovered.snapshot.error, undefined); assert.equal(h.adapter.dispatched.length, 0);
    } finally { reopened.close(); }
  } finally { h.close(); }
});

test('diagnostics expose safe validation rules but never arbitrary paths, patterns, messages or secrets', () => {
  const error = new ContractValidationError('private Bearer secret D:\\Users\\Jane Doe\\client', [
    '/effects/createdIds/0 must match format "uuid"',
    '/secret-token/createdIds must NOT have more than 256 items',
    '/code must match pattern "private-token"',
    '/warnings/0 must be string',
  ]);
  const wrapper = new ConnectorFailure('execution_unresolved', 'curated'); wrapper.cause = error;
  const published = publicError(wrapper, randomUUID(), { stage: 'result_delivery', dispatched: true });
  assertContract('ApiError', published);
  assert.match(published.details!.summary!, /\/effects\/createdIds\/0 must match format "uuid"/);
  for (const needle of ['secret-token', 'private-token', 'Bearer', 'Jane', 'D:']) assert.ok(!JSON.stringify(published).includes(needle));
  const semantic = publicError(new ContractValidationError('Effect counts and truncation markers disagree.'), randomUUID());
  assert.match(semantic.details!.summary!, /Effect counts and truncation markers disagree/);
});
