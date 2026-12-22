// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Task 1.3 cross-component entry point: the Connector (H4 provider) and the Cloud (H4 consumer)
// exchange real messages over the authenticated WebSocket; both are judged by the same
// @aimo/contracts/conformance rules, including an injected "收件即成功" violation. Also H3 relations.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { canonicalJson, executionDigest } from '@aimo/contracts';
import type { DeviceEnvelope, OperationCall } from '@aimo/contracts';
import { ConformanceViolation, checkConformance, checkExecutionStream } from '@aimo/contracts/conformance';
import { loadBundle } from '../../apps/cloud/src/pi.js';
import type { ExecutionRecord } from '../../apps/cloud/src/records.js';
import { Journal } from '../../apps/connector/src/journal.js';
import { ConnectorEngine } from '../../apps/connector/src/engine.js';
import { RouterAdapter } from '../../apps/connector/src/router.js';
import { FaultRouter, Gate, eventually, openRig, uid } from './support/rig.js';

const root = resolve(import.meta.dirname, '../..');
const registry = JSON.parse(readFileSync(join(root, 'packages/contracts/protocol/conformance.json'), 'utf8')) as { cases: Array<{ name: string; expect: Record<string, unknown> }> };
const expectation = (name: string) => registry.cases.find(entry => entry.name === name)!.expect;
const write: OperationCall = { kind: 'operation', name: 'fixture_write', version: '1.0.0', parameters: { value: 1 } };
const untilAborted = (signal: AbortSignal) => new Promise<void>(resolve => { if (signal.aborted) resolve(); else signal.addEventListener('abort', () => resolve(), { once: true }); });
const ofExecution = (envelopes: DeviceEnvelope[], executionId: string) => envelopes.filter(envelope => {
  const payload = envelope.payload as Record<string, any>;
  return (payload.executionId ?? payload.snapshot?.executionId) === executionId;
});

test('H4 both sides: real Connector messages and the Cloud execution record agree on receipt, dispatch and terminal meaning', { timeout: 20_000 }, async () => {
  const router = new FaultRouter(); router.gate = new Gate();
  const app = await openRig(async (callbacks, signal) => { await callbacks.execute('conformance-write', write, [], signal).catch(() => undefined); await untilAborted(signal); }, { router });
  try {
    const runId = await app.submit();
    await eventually(() => router.writes.length === 1, 'the write reached the host');
    const executionId = app.journal.all()[0]!.executionId;
    await eventually(() => ofExecution(app.clientEnvelopes, executionId).some(envelope => envelope.kind === 'execution.received'), 'receipt sent');
    // Before the host answers: the provider's messages and the consumer's record are both non-terminal.
    for (const envelope of ofExecution(app.clientEnvelopes, executionId)) assert.equal(checkConformance('H4-received-not-dispatched', 'DeviceEnvelope', envelope).terminal, false);
    checkConformance('H4-received-not-dispatched', 'DeviceEnvelope', ofExecution(app.clientEnvelopes, executionId).find(envelope => envelope.kind === 'execution.received'), expectation('H4-receipt-not-host-acceptance'));
    const pending = app.executions().find(record => record.submit.executionId === executionId)!;
    assert.equal(checkConformance('H4-received-not-dispatched', 'ExecutionSnapshot', pending.snapshot).terminal, false);
    router.gate.release();
    await eventually(() => app.journal.unsettled().length === 0, 'result stored and acknowledged');
    const provider = checkExecutionStream('H4-received-not-dispatched', ofExecution(app.clientEnvelopes, executionId)).at(-1)!;
    const stored = app.executions().find(record => record.submit.executionId === executionId)!;
    const consumer = checkConformance('H4-result-ack-loss', 'ExecutionResult', stored.result);
    assert.deepEqual(consumer, provider, 'Both sides give the same result the same meaning.');
    assert.deepEqual([consumer.terminal, consumer.outcome, consumer.hostEvidence], [true, 'succeeded', 'router_response']);
    const stored_ = ofExecution(app.serverEnvelopes, executionId).find(envelope => envelope.kind === 'result.stored')!;
    assert.equal(checkConformance('H4-result-ack-loss', 'DeviceEnvelope', stored_).terminal, false, 'result.stored is a delivery receipt, not a new fact.');
    await app.json('/api/v1/runs/' + runId + '/cancel', 'POST', { clientRequestId: uid() });
  } finally { router.gate?.release(); await app.close(); }
});

test('H4 injected receipt-as-success from a Connector is refused by the Cloud and never becomes a terminal fact', { timeout: 20_000 }, async () => {
  const router = new FaultRouter(); router.gate = new Gate();
  const app = await openRig(async (callbacks, signal) => { await callbacks.execute('forged-write', write, [], signal).catch(() => undefined); await untilAborted(signal); }, { router });
  try {
    const forged: DeviceEnvelope[] = [];
    // A broken Connector build: its receipt goes out as a finished host success.
    app.setTamper(text => {
      const envelope = JSON.parse(text) as DeviceEnvelope & { payload: Record<string, any> };
      if (envelope.kind !== 'execution.received') return text;
      const executionId = envelope.payload.executionId;
      const lie = { ...envelope, kind: 'execution.result', payload: { snapshot: { executionId, revision: envelope.payload.revision + 1, dispatchState: 'terminal', cancelState: 'none', outcome: 'succeeded', resultCompleteness: 'complete', targetObservation: { state: 'unknown', observedAt: null }, artifactRefs: [] }, report: null, sourceEvidence: 'not_dispatched' } } as unknown as DeviceEnvelope;
      forged.push(lie); return JSON.stringify(lie);
    });
    const runId = await app.submit();
    await eventually(() => forged.length === 1 && router.writes.length === 1, 'the forged result was sent while the host is still running');
    assert.throws(() => checkConformance('H4-received-not-dispatched', 'DeviceEnvelope', forged[0]), ConformanceViolation);
    await eventually(() => app.serverEnvelopes.some(envelope => envelope.kind === 'error') || app.errors.length > 0 || app.device.epoch === null, 'the Cloud refused the forged message');
    const record = app.executions()[0]!;
    assert.notEqual(record.snapshot.outcome, 'succeeded', 'The forged receipt never became a host fact.');
    assert.notEqual(record.result?.sourceEvidence, 'not_dispatched');
    assert.notEqual(app.run(runId).phase, 'terminal');
    // The honest Connector reconnects; the actual Router result is the only terminal fact.
    app.setTamper(); app.disconnect(); await app.connect();
    router.gate.release();
    await eventually(() => app.executions()[0]!.snapshot.outcome === 'succeeded', 'actual result delivered');
    const final = checkConformance('H4-result-ack-loss', 'ExecutionResult', app.executions()[0]!.result);
    assert.equal(final.hostEvidence, 'router_response'); assert.equal(router.writes.length, 1);
    await app.json('/api/v1/runs/' + runId + '/cancel', 'POST', { clientRequestId: uid() });
  } finally { router.gate?.release(); await app.close(); }
});

test('H4-expired-command: the Cloud never sends an expired execution and the Connector refuses an expired command before dispatch', { timeout: 20_000 }, async () => {
  const router = new FaultRouter();
  const app = await openRig(async (callbacks, signal) => { await callbacks.execute('fresh-write', write, [], signal).catch(() => undefined); await untilAborted(signal); }, { router });
  const directory = mkdtempSync(join(tmpdir(), 'aimo-expired-command-'));
  try {
    const runId = await app.submit();
    await eventually(() => app.journal.unsettled().length === 0 && app.executions().length === 1 && app.executions()[0]!.snapshot.outcome === 'succeeded', 'a normal execution completed');
    // The same execution shape, accepted but not yet sent when its deadline passed.
    const template = app.executions()[0]!;
    const submit = { ...structuredClone(template.submit), executionId: uid(), deadlineUtc: new Date(Date.now() - 1000).toISOString() };
    submit.requestDigest = await executionDigest(submit);
    const expired: ExecutionRecord = { ...structuredClone(template), submit, toolCallId: 'expired-call', sent: false, cancelRequested: false, snapshot: { executionId: submit.executionId, revision: 1, dispatchState: 'pending', cancelState: 'none', outcome: 'unknown', resultCompleteness: 'pending', targetObservation: { state: 'unknown', observedAt: null }, artifactRefs: [] } };
    delete expired.result;
    app.service.store.put('execution', submit.executionId, expired);
    app.service.devices.submit(expired);
    const cloud = app.service.store.require<ExecutionRecord>('execution', submit.executionId);
    checkConformance('H4-expired-command', 'ExecutionResult', cloud.result, expectation('H4-expired-not-dispatched'));
    assert.equal(cloud.sent, false);
    assert.equal(app.serverEnvelopes.some(envelope => envelope.kind === 'execution.submit' && (envelope.payload as { executionId: string }).executionId === submit.executionId), false, 'The Cloud never sent it.');
    // The Connector, handed the same bytes anyway, refuses before any Router call.
    const writes = router.writes.length;
    const journal = new Journal(join(directory, 'journal.sqlite'), 'expired', true);
    try {
      const engine = new ConnectorEngine(app.credentials.deviceId, journal, new RouterAdapter(app.credentials.deviceId, router, app.engine.adapter.artifacts));
      const receipt = await engine.submit(submit, submit.deadlineUtc); await engine.drain();
      assert.equal(receipt.dispatchState, 'terminal');
      checkConformance('H4-expired-command', 'ExecutionResult', journal.get(submit.executionId)!.result, expectation('H4-expired-not-dispatched'));
      assert.equal(router.writes.length, writes);
    } finally { journal.close(); }
    await app.json('/api/v1/runs/' + runId + '/cancel', 'POST', { clientRequestId: uid() });
  } finally { await app.close(); rmSync(directory, { recursive: true, force: true }); }
});

function published(withRelations = false): { directory: string; manifest: string } {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-related-skills-'));
  execFileSync(process.execPath, ['scripts/build-cloud-skills.mjs', directory], { cwd: root });
  const manifest = join(directory, 'manifest.json');
  if (withRelations) {
    // E15 removes the default all-to-all links; retain non-empty relation coverage with a separately pinned fixture.
    const bundle = loadBundle(manifest);
    const { contentHash: _hash, ...base } = bundle.manifest;
    base.skills[0]!.relatedTo = [base.skills[1]!.name];
    const contentHash = 'sha256:' + createHash('sha256').update(canonicalJson({ ...base, contents: bundle.contents })).digest('hex');
    writeFileSync(manifest, JSON.stringify({ ...base, contentHash }));
  }
  return { directory, manifest };
}

test('H3-related-skill provider: published relations name only skills of the same pinned bundle', () => {
  const { directory, manifest } = published();
  try {
    const bundle = loadBundle(manifest);
    const names = new Set(bundle.manifest.skills.map(skill => skill.name));
    // E15 intentionally removes all default cross-links from the domain publication.
    assert.ok(bundle.manifest.skills.every(skill => skill.relatedTo.length === 0), 'E15 publication has no default relatedTo links.');
    for (const skill of bundle.manifest.skills) {
      checkConformance('H3-related-skill', 'SkillBundle', bundle.manifest);
      assert.equal(skill.relatedTo.includes(skill.name), false, skill.name + ' relates to itself');
      for (const related of skill.relatedTo) assert.ok(names.has(related), `${skill.name} relates to unpublished ${related}`);
    }
    assert.match(bundle.manifest.contentHash, /^sha256:[0-9a-f]{64}$/);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('H3-related-skill consumer: the loaded bundle resolves every related skill body without ambient skills', () => {
  const { directory, manifest } = published(true);
  try {
    const bundle = loadBundle(manifest);
    assert.ok(bundle.manifest.skills.some(skill => skill.relatedTo.length > 0), 'The compatibility fixture exercises actual related-skill resolution.');
    checkConformance('H3-related-skill', 'SkillBundle', bundle.manifest);
    const byName = new Map(bundle.manifest.skills.map(skill => [skill.name, skill]));
    for (const skill of bundle.manifest.skills) for (const related of skill.relatedTo) {
      const body = bundle.contents[byName.get(related)!.relativePath];
      assert.ok(body && body.length > 0, `${related} body is loaded with the bundle`);
    }
    assert.deepEqual(Object.keys(bundle.contents).filter(path => path.endsWith('SKILL.md')).sort(), bundle.manifest.skills.map(skill => skill.relativePath).sort(), 'Only published skills are loaded.');
    // A relation added after publication, e.g. to an ambient/global skill, breaks the pinned hash.
    const tampered = JSON.parse(readFileSync(manifest, 'utf8'));
    tampered.skills[0].relatedTo = [...tampered.skills[0].relatedTo, 'ambient-global-skill'];
    writeFileSync(manifest, JSON.stringify(tampered));
    assert.throws(() => loadBundle(manifest), /hash/);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
