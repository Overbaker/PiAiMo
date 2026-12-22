// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { assertContract, getSchema } from '@aimo/contracts/executor';
import type { ApiError, CodeCall, ExecutionResult, ExecutionSubmit } from '@aimo/contracts/executor';
import { RouterAdapter } from '../src/router.js';
import type { RouterPort } from '../src/router.js';
import { RouterError } from '../src/generated/router-client.js';
import { ConnectorFailure, SUMMARY_LIMIT, atStage, failureCause, failureStage, publicError } from '../src/errors.js';
import type { FailureStage } from '../src/errors.js';
import type { EngineEvent } from '../src/engine.js';
import { DeviceSession } from '../src/channel.js';
import { prepareSupportFiles } from '../src/code-package.js';
import { FakeArtifacts, documentId, harness, hostId, submit, success } from './helpers.js';

/** Deterministic PRNG so a failing case is reproducible from its seed. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => { state = (state + 0x6d2b79f5) >>> 0; let t = state; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const alnum = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const pick = <T>(next: () => number, values: readonly T[]): T => values[Math.floor(next() * values.length)]!;
const word = (next: () => number, length: number): string => Array.from({ length }, () => pick(next, [...alnum])).join('');
/** Each hazard embeds a unique needle that must never reach the public summary. */
const hazards: ((needle: string, next: () => number) => string)[] = [
  needle => `C:\\Users\\Jane Doe\\Private Client\\${needle} model.3dm`,
  needle => `\\\\fileserver\\share\\${needle}\\model.3dm`,
  needle => `/home/${needle}/.aimo/journal.sqlite`,
  needle => `C:\\项目\\客户资料\\${needle}模型.3dm`,
  needle => `/Users/jané/Désktop/${needle}-plan.gh`,
  needle => `https:%2F%2Fuser:${needle}@example.com%2Fx`,
  needle => `"api_key":"${needle}"`,
  needle => `"token":"机密值${needle}"`,
  needle => `Bearer ${needle}`,
  needle => `https://cloud.example/download?token=${needle}`,
  needle => `{"secret":"${needle}"}`,
  needle => `failed\n    at CloudArtifacts.download (/srv/app/${needle}.js:12:5)`,
  (needle, next) => `payload ${needle}${word(next, 30)}0`,
];
const needleFor = (next: () => number): string => 'Zq' + word(next, 10) + '7';
function hazardousText(next: () => number, needles: string[]): string {
  const parts: string[] = [];
  for (let index = 0, count = 1 + Math.floor(next() * 4); index < count; index++) {
    const needle = needleFor(next); needles.push(needle);
    parts.push(pick(next, ['download failed:', 'during', '—', 'status 502']), pick(next, hazards)(needle, next));
  }
  if (next() < 0.3) parts.push('y'.repeat(Math.floor(next() * 3000)));
  return parts.join(' ');
}
/** Hazards go into messages, class names, codes and statuses alike. */
function hazardousError(next: () => number): { error: unknown; needles: string[] } {
  const needles: string[] = [];
  const link = (depth: number): unknown => {
    const message = hazardousText(next, needles);
    const cause = depth < 3 && next() < 0.6 ? link(depth + 1) : undefined;
    const base = pick(next, [
      () => new TypeError(message, cause ? { cause } : undefined),
      () => new Error(message, cause ? { cause } : undefined),
      () => Object.assign(new RouterError('RouterBusy', message), cause ? { cause } : {}),
      () => Object.assign(new ConnectorFailure('artifact_transfer_failed', message), cause ? { cause } : {}),
      () => message,
    ])();
    if (typeof base === 'object' && next() < 0.5) {
      const hostile = hazardousText(next, needles);
      if (next() < 0.5) Object.defineProperty(base, 'name', { value: hostile });
      else Object.assign(base, { code: hostile, status: hostile });
    }
    return base;
  };
  return { error: link(0), needles };
}
const summaryGrammar = /^stage=[a-z_]+; cause=[a-z_]+; chain=(?:[A-Za-z]{1,40}(?:\((?:[A-Za-z_]{1,64}|E[A-Z0-9_]{2,20}|HTTP \d{3})(?:, HTTP \d{3})?\))?)(?: > [A-Za-z]{1,40}(?:\((?:[A-Za-z_]{1,64}|E[A-Z0-9_]{2,20}|HTTP \d{3})(?:, HTTP \d{3})?\))?)*(?:; validation=.{1,400})?$/;

test('public summaries contain only allowlisted facts, never message text, and stay within 512 characters', () => {
  for (let seed = 1; seed <= 800; seed++) {
    const next = random(seed);
    const { error, needles } = hazardousError(next);
    const stage = pick(next, ['discovery', 'input_download', 'code_decode', undefined] as const);
    const published = publicError(stage ? atStage(error, stage) : error, randomUUID(), { dispatched: false });
    const summary = published.details!.summary!;
    assert.ok(summary.length >= 1 && summary.length <= SUMMARY_LIMIT, `seed ${seed}: length ${summary.length}`);
    for (const needle of needles) assert.ok(!summary.includes(needle), `seed ${seed}: leaked ${needle} in ${summary}`);
    assert.match(summary, summaryGrammar, `seed ${seed}: ${summary}`);
    // ConnectorFailure codes and messages are curated in code; the generator's are hostile.
    assertContract<ApiError>('ApiError', { ...published, code: 'curated', message: 'curated' });
  }
});

test('reported leak inputs, spaced Windows paths and non-ASCII names never reach the summary', () => {
  const inputs = [
    'https:%2F%2Fuser:shortsecret@example.com%2Fx',
    '"api_key":"shortsecret"',
    '"token":"机密值"',
    'C:\\Users\\Jane Doe\\Private Client\\secret model.3dm',
    'D:\\设计\\客户\\机密模型.3dm',
    '/Users/jané/Désktop/plan secret.gh',
  ];
  for (const input of inputs) {
    const errors: unknown[] = [
      new Error(input), new TypeError('fetch failed', { cause: new Error(input) }), new ConnectorFailure('artifact_transfer_failed', input), input,
      Object.defineProperty(new Error('x'), 'name', { value: input }), Object.assign(new Error('x'), { code: input, status: input }),
    ];
    for (const error of errors) {
      const summary = publicError(error, randomUUID()).details!.summary!;
      for (const fragment of ['shortsecret', 'api_key', '机密', 'Jane', 'Private', 'secret', '设计', 'jané', 'Désktop', 'example.com', '%2F']) assert.ok(!summary.includes(fragment), `${fragment} leaked from ${input}: ${summary}`);
      assert.match(summary, summaryGrammar);
    }
  }
  assert.equal(publicError(new TypeError('fetch failed', { cause: Object.assign(new Error('x'), { code: 'ECONNREFUSED' }) }), randomUUID(), { stage: 'input_download' }).details!.summary, 'stage=input_download; cause=network; chain=TypeError > Error(ECONNREFUSED)');
  assert.equal(publicError(Object.assign(new Error('bad gateway'), { status: 502 }), randomUUID()).details!.summary, 'stage=unknown; cause=unexpected; chain=Error(HTTP 502)');
});

test('cause and stage resolve through wrappers, bounded and cycle-safe', () => {
  const network = Object.assign(new Error('x'), { code: 'ECONNRESET' });
  const wrapped = new ConnectorFailure('execution_unresolved', 'wrapped', 'transport'); wrapped.cause = network;
  assert.equal(failureCause(wrapped), 'network');
  assert.equal(publicError(wrapped, randomUUID()).code, 'execution_unresolved', 'public code is kept');
  const timeout = new ConnectorFailure('artifact_transfer_failed', 'x'); timeout.cause = new TypeError('fetch failed', { cause: Object.assign(new Error('t'), { name: 'TimeoutError' }) });
  assert.equal(failureCause(timeout), 'timeout');
  const refused = new ConnectorFailure('RouterBusy', 'x'); refused.cause = new RouterError('RouterBusy', 'queue');
  const outer = new ConnectorFailure('execution_unresolved', 'x'); outer.cause = refused;
  assert.equal(failureCause(outer), 'router_refusal');
  assert.equal(failureCause(new ConnectorFailure('target_not_observed', 'x')), 'connector_refusal');
  // Innermost recorded stage wins through wrappers.
  const inner = atStage(new Error('inner'), 'code_decode') as Error;
  const middle = atStage(new Error('middle', { cause: inner }), 'input_download');
  assert.equal(failureStage(new Error('outer', { cause: middle })), 'code_decode');
  // Cycles and very deep chains terminate.
  const a = new Error('a'); const b = new Error('b', { cause: a }); (a as { cause?: unknown }).cause = b;
  assert.equal(failureCause(a), 'unexpected'); assert.equal(failureStage(a), undefined);
  let deep: unknown = atStage(new Error('bottom'), 'discovery');
  for (let index = 0; index < 10_000; index++) deep = new Error('level', { cause: deep });
  assert.equal(failureStage(deep), undefined, 'only a bounded prefix of the chain is inspected');
  assert.ok(publicError(deep, randomUUID()).details!.summary!.length <= SUMMARY_LIMIT);
});

class StageRouter implements RouterPort {
  status = async () => ({ State: 'Ready' });
  listInstances = async () => [{ HostInstanceId: hostId, Kind: 'Rhino', State: 'Ready', Documents: [{ DocumentId: documentId, DisplayName: 'A document' }], Lanes: [{ Name: 'AiMo.Rhino', State: 'Ready' }] }];
  describeCapabilities = async () => ({ Operations: [] });
  execute = async () => ({ ...success(), Payload: { Operations: [{ Name: 'test_operation', Version: '1.0.0', Scope: 'RhinoDocument', ParameterSchema: JSON.stringify({ type: 'object', additionalProperties: false, properties: { value: { type: 'number' } }, required: ['value'] }), ResultSchema: '{"type":"object"}' }] } });
  sequence = async () => ({});
  compose = async () => ({});
  getRun = async () => ({});
  cancelRun = async () => 'CancelAccepted';
}
const rhinoTarget = { kind: 'host_selector' as const, deviceId: 'device-one', hostInstanceId: hostId, targetKind: 'Rhino' as const, scope: 'RhinoDocument' as const, documentId };
const codeCall = { kind: 'code' as const, lane: 'CSharpCode' as const, codeArtifactRef: { artifactId: 'code-one', version: 2 } };
const fetchFailure = () => new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:443 https://cloud.example/x?token=abc123secret'), { code: 'ECONNREFUSED' }) });

test('prepare attributes each failure to its stage and keeps the thrown error and its code', async () => {
  const cases: { stage: FailureStage; code: string; cause: string; setup: () => Promise<{ adapter: RouterAdapter; input: ExecutionSubmit }> }[] = [
    { stage: 'admission', code: 'device_mismatch', cause: 'connector_refusal', setup: async () => ({ adapter: new RouterAdapter('device-one', new StageRouter(), new FakeArtifacts()), input: await submit({ target: { ...rhinoTarget, deviceId: 'device-two' } }) }) },
    { stage: 'discovery', code: 'connector_failure', cause: 'network', setup: async () => {
      const adapter = new RouterAdapter('device-one', new StageRouter(), new FakeArtifacts());
      adapter.discover = async () => { throw fetchFailure(); };
      return { adapter, input: await submit({ target: rhinoTarget, operationOrCode: codeCall }) };
    } },
    { stage: 'target_validation', code: 'target_not_observed', cause: 'connector_refusal', setup: async () => ({ adapter: new RouterAdapter('device-one', new StageRouter(), new FakeArtifacts()), input: await submit({ target: { ...rhinoTarget, documentId: randomUUID() }, operationOrCode: codeCall }) }) },
    { stage: 'input_download', code: 'connector_failure', cause: 'network', setup: async () => {
      const artifacts = new FakeArtifacts(); artifacts.download = async () => { throw fetchFailure(); };
      return { adapter: new RouterAdapter('device-one', new StageRouter(), artifacts), input: await submit({ target: rhinoTarget, operationOrCode: codeCall }) };
    } },
    { stage: 'code_decode', code: 'connector_failure', cause: 'invalid_encoding', setup: async () => {
      const artifacts = new FakeArtifacts(); artifacts.inputBytes = Buffer.from([0xff, 0xfe, 0x00]);
      return { adapter: new RouterAdapter('device-one', new StageRouter(), artifacts), input: await submit({ target: rhinoTarget, operationOrCode: codeCall }) };
    } },
    { stage: 'request_build', code: 'remote_path_forbidden', cause: 'connector_refusal', setup: async () => ({ adapter: new RouterAdapter('device-one', new StageRouter(), new FakeArtifacts()), input: await submit({ target: rhinoTarget, operationOrCode: { kind: 'operation', name: 'test_operation', version: '1.0.0', parameters: { value: 'C:\\Users\\me\\secret.gh' } } }) }) },
    { stage: 'request_build', code: 'connector_failure', cause: 'contract_violation', setup: async () => ({ adapter: new RouterAdapter('device-one', new StageRouter(), new FakeArtifacts()), input: await submit({ target: rhinoTarget, operationOrCode: { kind: 'operation', name: 'test_operation', version: '1.0.0', parameters: { value: 'two' } } }) }) },
  ];
  for (const item of cases) {
    const { adapter, input } = await item.setup();
    const error = await adapter.prepare(input, randomUUID()).then(() => assert.fail(`${item.stage} should fail`), (caught: unknown) => caught);
    if (item.code !== 'connector_failure') assert.ok(error instanceof ConnectorFailure && error.code === item.code, `${item.stage}: original ConnectorFailure is rethrown`);
    assert.equal(failureStage(error), item.stage);
    const published = publicError(error, input.executionId, { dispatched: false });
    assert.equal(published.code, item.code);
    assert.deepEqual({ stage: published.details!.stage, cause: published.details!.cause, dispatched: published.details!.dispatched }, { stage: item.stage, cause: item.cause, dispatched: false });
    assert.match(published.details!.summary!, summaryGrammar);
  }
  // A successful prepare still observes discovery reads only; nothing is dispatched by prepare.
  const router = new StageRouter(); let executed = 0; const original = router.execute; router.execute = async () => { executed++; return original(); };
  await new RouterAdapter('device-one', router, new FakeArtifacts()).prepare(await submit({ target: rhinoTarget, operationOrCode: codeCall }), randomUUID());
  assert.equal(executed, 1, 'the only Router execute during prepare is the read-only capability discovery');
});

test('a failed input download reports stage, not dispatched and a sanitized summary; its traceId resolves locally first', async () => {
  const h = harness();
  try {
    const seen: { traceId: string; resolved: boolean }[] = [];
    h.engine.onEvent = (event: EngineEvent) => {
      const error = event.kind === 'execution.result' ? event.payload.snapshot.error : event.payload.error;
      if (error) seen.push({ traceId: error.traceId, resolved: h.journal.diagnostic(error.traceId) !== null });
    };
    h.adapter.prepare = async () => { throw atStage(new TypeError('fetch failed for C:\\Users\\han\\AppData\\aimo\\run\\code.cs', { cause: Object.assign(new Error('getaddrinfo ENOTFOUND cloud.example Bearer tok_live_42'), { code: 'ENOTFOUND' }) }), 'input_download'); };
    const input = await submit();
    await h.engine.submit(input); await h.engine.drain();
    const row = h.journal.get(input.executionId)!;
    const result = assertContract<ExecutionResult>('ExecutionResult', row.result);
    assert.equal(result.sourceEvidence, 'not_dispatched'); assert.equal(result.snapshot.outcome, 'failed');
    const error = result.snapshot.error!;
    assert.equal(error.code, 'connector_failure');
    assert.equal(error.details!.stage, 'input_download'); assert.equal(error.details!.dispatched, false); assert.equal(error.details!.cause, 'network');
    assert.equal(error.details!.summary, 'stage=input_download; cause=network; chain=TypeError > Error(ENOTFOUND)');
    assert.ok(seen.length > 0 && seen.every(entry => entry.resolved), 'every emitted traceId was already persisted');
    const diagnostic = h.journal.diagnostic(error.traceId)!;
    assert.equal(diagnostic.executionId, input.executionId); assert.equal(diagnostic.stage, 'input_download'); assert.equal(diagnostic.dispatched, false);
    assert.equal(diagnostic.summary, error.details!.summary);
    assert.match(diagnostic.chain[0]!.message, /C:\\Users\\han/, 'the local record keeps the unredacted cause');
    assert.equal(diagnostic.chain[1]!.code, 'ENOTFOUND');
    assert.ok(diagnostic.chain[0]!.stack);
    assert.equal(h.journal.diagnostic(randomUUID()), null);
  } finally { h.close(); }
});

test('dispatched is false for every not_dispatched terminal and true once the Router accepted the execution', async () => {
  const h = harness();
  try {
    // Admission refusal.
    const expired = await submit({ deadlineUtc: new Date(Date.now() - 1000).toISOString() });
    await h.engine.submit(expired);
    const refusal = h.journal.get(expired.executionId)!.result!;
    assert.equal(refusal.sourceEvidence, 'not_dispatched');
    assert.deepEqual([refusal.snapshot.error!.details!.stage, refusal.snapshot.error!.details!.dispatched, refusal.snapshot.error!.code], ['admission', false, 'request_expired']);
    // Router refusal before admission keeps not_dispatched semantics.
    h.adapter.dispatch = async () => { throw new RouterError('RouterBusy', 'queue full'); };
    const busy = await submit();
    await h.engine.submit(busy); await h.engine.drain();
    const busyResult = h.journal.get(busy.executionId)!.result!;
    assert.equal(busyResult.sourceEvidence, 'not_dispatched');
    assert.deepEqual([busyResult.snapshot.error!.details!.stage, busyResult.snapshot.error!.details!.dispatched, busyResult.snapshot.error!.details!.cause, busyResult.snapshot.error!.code], ['dispatch', false, 'router_refusal', 'RouterBusy']);
    // After the Router ran the execution, a delivery failure is dispatched.
    h.adapter.artifacts.failUpload = true;
    h.adapter.dispatch = async prepared => { h.adapter.dispatched.push(prepared); return { value: { ...success(String(prepared.request.runId)), Payload: { OutputSize: 1024, OutputName: 'facade.3dm' } } }; };
    const ran = await submit();
    await h.engine.submit(ran); await h.engine.drain();
    const ranRow = h.journal.get(ran.executionId)!;
    assert.equal(ranRow.result!.sourceEvidence, 'router_response');
    assert.deepEqual([ranRow.snapshot.error!.details!.stage, ranRow.snapshot.error!.details!.dispatched], ['result_delivery', true]);
    assert.equal(h.journal.diagnostic(ranRow.snapshot.error!.traceId)!.dispatched, true);
    assert.deepEqual(ranRow.result!.snapshot, ranRow.snapshot, 'the result carries the same recorded error');
    for (const id of [expired.executionId, busy.executionId, ran.executionId]) assertContract('ExecutionSnapshot', h.journal.get(id)!.snapshot);
  } finally { h.close(); }
});

test('support files attribute validation, download and decode boundaries', async () => {
  const input = await submit();
  const lanes = ['CSharpCode', 'CSharpCodePackage'] as const;
  const call = (path = 'Lib.cs'): CodeCall => ({ kind: 'code', lane: 'CSharpCode', codeArtifactRef: { artifactId: 'code-one', version: 1 }, supportFiles: [{ path, artifactRef: { artifactId: 'lib-one', version: 1 } }] });
  const stageOf = (promise: Promise<unknown>) => promise.then(() => assert.fail('should fail'), (error: unknown) => ({ stage: failureStage(error), cause: failureCause(error), code: (error as ConnectorFailure).code }));
  const invalid = new FakeArtifacts(); invalid.download = async () => ({ path: '/managed/lib.cs', bytes: Buffer.from([0xc3, 0x28]) });
  assert.deepEqual(await stageOf(prepareSupportFiles(call(), false, lanes, 10, invalid, input, randomUUID())), { stage: 'code_decode', cause: 'invalid_encoding', code: 'code_package_invalid' });
  const offline = new FakeArtifacts(); offline.download = async () => { throw fetchFailure(); };
  assert.deepEqual((await stageOf(prepareSupportFiles(call(), false, lanes, 10, offline, input, randomUUID()))).stage, 'input_download');
  assert.deepEqual((await stageOf(prepareSupportFiles(call('../escape.cs'), false, lanes, 10, new FakeArtifacts(), input, randomUUID()))).stage, 'request_build');
  assert.deepEqual((await stageOf(prepareSupportFiles(call(), false, ['CSharpCode'], 10, new FakeArtifacts(), input, randomUUID()))).stage, 'target_validation');
  // The Router adapter's own broader stage does not override the support-file boundary.
  const tagged = atStage(atStage(new Error('decode'), 'code_decode'), 'input_download');
  assert.equal(failureStage(tagged), 'code_decode');
});

test('dispatched stays false when the durable intent committed but no Router send was attempted', async () => {
  const h = harness();
  try {
    const engine = h.engine as unknown as { emit: (row: { snapshot: { dispatchState: string } }) => void };
    const emit = engine.emit.bind(h.engine);
    let failures = 0;
    engine.emit = row => { if (row.snapshot.dispatchState === 'dispatch_intent' && failures++ === 0) throw new Error('event projection failed'); emit(row); };
    const input = await submit();
    await h.engine.submit(input); await h.engine.drain();
    const row = h.journal.get(input.executionId)!;
    assert.equal(h.adapter.dispatched.length, 0, 'nothing was sent to the Router');
    assert.equal(row.snapshot.error!.details!.dispatched, false);
    assert.equal(row.snapshot.error!.details!.stage, 'dispatch');
    assert.equal(h.journal.diagnostic(row.snapshot.error!.traceId)!.dispatched, false);
    // Once the send is attempted, the same kind of failure is dispatched.
    engine.emit = emit;
    h.adapter.dispatch = async () => { throw Object.assign(new Error('pipe closed'), { code: 'EPIPE' }); };
    const sent = await submit();
    await h.engine.submit(sent); await h.engine.drain();
    const sentRow = h.journal.get(sent.executionId)!;
    assert.deepEqual([sentRow.result!.sourceEvidence, sentRow.snapshot.error!.code, sentRow.snapshot.error!.details!.stage, sentRow.snapshot.error!.details!.dispatched, sentRow.snapshot.error!.details!.cause], ['unresolved', 'execution_unresolved', 'dispatch', true, 'network']);
    // A recovery query that fails reports the recovery stage and the underlying cause.
    const recovering = await submit();
    h.adapter.dispatch = async prepared => { h.adapter.dispatched.push(prepared); throw new TypeError('fetch failed', { cause: Object.assign(new Error('x'), { code: 'ECONNRESET' }) }); };
    await h.engine.submit(recovering); await h.engine.drain();
    h.adapter.router.getRun = async () => { throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }); };
    await h.engine.query(recovering.executionId);
    const recovered = h.journal.get(recovering.executionId)!;
    assert.equal(recovered.snapshot.error!.code, 'execution_unresolved');
    assert.equal(recovered.snapshot.error!.details!.dispatched, true);
  } finally { h.close(); }
});

test('every published traceId stays resolvable past many failures; identical repeats keep one traceId', async () => {
  const h = harness();
  try {
    const input = await submit();
    h.adapter.dispatch = async prepared => { h.adapter.dispatched.push(prepared); throw Object.assign(new Error('lost'), { code: 'ECONNRESET' }); };
    await h.engine.submit(input); await h.engine.drain();
    const traces = new Set<string>([h.journal.get(input.executionId)!.snapshot.error!.traceId]);
    const codes = ['EPIPE', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'ENETDOWN', 'ECONNABORTED', 'ECONNREFUSED', 'EACCES', 'ENOENT', 'EBUSY', 'EMFILE', 'ENOSPC', 'EPERM', 'EROFS', 'EEXIST', 'EISDIR', 'ENOTDIR', 'EINVAL', 'EIO'];
    for (const code of codes) {
      h.adapter.router.getRun = async () => { throw Object.assign(new Error('query failed'), { code }); };
      await h.engine.query(input.executionId);
      traces.add(h.journal.get(input.executionId)!.snapshot.error!.traceId);
    }
    assert.ok(traces.size > 16, `distinct failures: ${traces.size}`);
    for (const traceId of traces) assert.ok(h.journal.diagnostic(traceId), traceId + ' resolves');
    // The same failure again reuses its first traceId rather than growing the record.
    h.adapter.router.getRun = async () => { throw Object.assign(new Error('query failed'), { code: 'EIO' }); };
    const before = h.journal.get(input.executionId)!.snapshot.error!.traceId;
    await h.engine.query(input.executionId); await h.engine.query(input.executionId);
    assert.equal(h.journal.get(input.executionId)!.snapshot.error!.traceId, before);
    assert.equal(h.journal.diagnostic(before)!.occurrences, 3);
    // Past the retention bound, only diagnostics of settled executions are dropped.
    h.journal.diagnosticCapacity = 4;
    const settled = await submit({ deadlineUtc: new Date(Date.now() - 1000).toISOString() });
    await h.engine.submit(settled);
    const settledRow = h.journal.get(settled.executionId)!;
    h.engine.acknowledge(settled.executionId, settledRow.snapshot.revision);
    const settledTrace = settledRow.snapshot.error!.traceId;
    h.adapter.router.getRun = async () => { throw Object.assign(new Error('again'), { code: 'EXDEV' }); };
    await h.engine.query(input.executionId);
    assert.equal(h.journal.diagnostic(settledTrace), null, 'a settled execution\'s diagnostic is pruned first');
    for (const traceId of traces) assert.ok(h.journal.diagnostic(traceId), 'unsettled execution diagnostics are never dropped');
  } finally { h.close(); }
});

/**
 * An older Cloud's strict ExecutionResult check. Its schema differs from today's only in lacking
 * the four optional ErrorDetails fields under additionalProperties:false, so it is today's strict
 * check plus a refusal of those names.
 */
const legacyErrorDetailKeys = Object.keys((getSchema('ErrorDetails') as { $defs: Record<string, { properties: Record<string, unknown> }> }).$defs.ErrorDetails!.properties).filter(key => !['stage', 'cause', 'dispatched', 'summary'].includes(key));
function legacyStrictResult(value: unknown): void {
  const result = assertContract<ExecutionResult>('ExecutionResult', value);
  const extra = Object.keys(result.snapshot.error?.details ?? {}).filter(key => !legacyErrorDetailKeys.includes(key));
  if (extra.length) throw new Error('Invalid ExecutionResult: unknown ErrorDetails ' + extra.join(', '));
}
test('diagnostic fields reach only a Cloud that advertised them; results pass the strict ExecutionResult path either way', async () => {
  for (const advertised of [false, true]) {
    const h = harness();
    try {
      const messages: string[] = [];
      const session = new DeviceSession({ credentials: { deviceId: 'device-one', deviceCredential: 'local-secret', channelUrl: 'wss://cloud.test/connector/v1/channel', protocolVersion: 'aimo/v1' }, connectorInstanceId: randomUUID(), cloudUrl: 'https://cloud.test', engine: h.engine }, text => messages.push(text));
      session.welcome({ schemaVersion: 'aimo/handshake/v1', kind: 'welcome', deviceId: 'device-one', protocolVersion: 'aimo/v1', connectionEpoch: 'epoch-one', heartbeatIntervalMs: 1000, maxMessageBytes: 4 * 1024 * 1024, serverTime: new Date().toISOString(), ...(advertised ? { connectorDiagnostics: 1 } : {}) });
      h.adapter.prepare = async () => { throw atStage(new TypeError('fetch failed', { cause: Object.assign(new Error('C:\\Users\\x'), { code: 'ENOTFOUND' }) }), 'input_download'); };
      const input = await submit();
      await session.receive(JSON.stringify({ schemaVersion: 'aimo/v1', commandId: randomUUID(), connectionEpoch: 'epoch-one', kind: 'execution.submit', sentAt: new Date().toISOString(), payload: input }));
      await h.engine.drain();
      const sent = messages.map(message => JSON.parse(message)).find(message => message.kind === 'execution.result')!.payload as ExecutionResult;
      assertContract<ExecutionResult>('ExecutionResult', sent);
      const details = sent.snapshot.error!.details!;
      if (advertised) {
        assert.deepEqual([details.stage, details.cause, details.dispatched], ['input_download', 'network', false]);
        assert.throws(() => legacyStrictResult(sent), 'an older strict Cloud would have refused this, hence the negotiation');
      } else {
        assert.deepEqual(Object.keys(details).sort(), ['executionId', 'sourceLayer']);
        legacyStrictResult(sent);
      }
      // Locally the full diagnostic is kept regardless of the peer.
      const local = h.journal.get(input.executionId)!.snapshot.error!;
      assert.equal(local.details!.stage, 'input_download');
      assert.equal(sent.snapshot.error!.traceId, local.traceId);
      assert.ok(h.journal.diagnostic(local.traceId));
      // The handshake hello never carries the fields (capabilities are not yet known).
      for (const snapshot of session.hello().unsettledExecutions) assert.equal(snapshot.error?.details?.stage, undefined);
    } finally { h.close(); }
  }
});

test('command errors from the channel are persisted with context before their traceId is sent', async () => {
  const h = harness();
  try {
    const messages: string[] = [];
    const session = new DeviceSession({ credentials: { deviceId: 'device-one', deviceCredential: 'local-secret', channelUrl: 'wss://cloud.test/connector/v1/channel', protocolVersion: 'aimo/v1' }, connectorInstanceId: randomUUID(), cloudUrl: 'https://cloud.test', engine: h.engine }, text => {
      const message = JSON.parse(text);
      if (message.kind === 'error') assert.ok(h.journal.diagnostic(message.payload.error.traceId), 'persisted before send');
      messages.push(text);
    });
    session.welcome({ schemaVersion: 'aimo/handshake/v1', kind: 'welcome', deviceId: 'device-one', protocolVersion: 'aimo/v1', connectionEpoch: 'epoch-one', heartbeatIntervalMs: 1000, maxMessageBytes: 4 * 1024 * 1024, serverTime: new Date().toISOString(), connectorDiagnostics: 1 });
    const executionId = randomUUID();
    await session.receive(JSON.stringify({ schemaVersion: 'aimo/v1', commandId: randomUUID(), connectionEpoch: 'epoch-one', kind: 'execution.query', sentAt: new Date().toISOString(), payload: { executionId } }));
    const error = messages.map(message => JSON.parse(message)).find(message => message.kind === 'error')!.payload.error as ApiError;
    assert.equal(error.code, 'execution_not_found');
    assert.deepEqual([error.details!.stage, error.details!.dispatched], ['recovery', false]);
    assert.equal(h.journal.diagnostic(error.traceId)!.executionId, executionId);
  } finally { h.close(); }
});
