// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Task 1.3 Connector entry point: the Connector is the H4 provider (and an H6 consumer). The fixed
// fixture bytes go through the real DeviceSession/engine/journal and every message it emits is
// checked with the same @aimo/contracts/conformance rules the Cloud uses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assertContract } from '@aimo/contracts/executor';
import type { DeviceEnvelope, ExecutionSubmit } from '@aimo/contracts/executor';
import { ConformanceViolation, checkConformance, checkExecutionStream, mergePatch } from '@aimo/contracts/conformance';
import type { HandoffSemantics } from '@aimo/contracts/conformance';
import { ConnectorEngine } from '../src/engine.js';
import type { EngineEvent } from '../src/engine.js';
import { DeviceSession } from '../src/channel.js';
import { harness, deferred } from './helpers.js';

const fixtures = JSON.parse(readFileSync(new URL('../../../packages/contracts/protocol/fixtures.json', import.meta.url), 'utf8')) as { valid: Array<{ name: string; value: unknown }> };
const registry = JSON.parse(readFileSync(new URL('../../../packages/contracts/protocol/conformance.json', import.meta.url), 'utf8')) as { cases: Array<{ name: string; sample: string; schema: string; fixture?: string; patch?: unknown; expect: Partial<HandoffSemantics> }> };
const fixture = (name: string) => structuredClone(fixtures.valid.find(entry => entry.name === name)!.value);
const expectation = (name: string) => registry.cases.find(entry => entry.name === name)!.expect;
const deviceId = 'device.one';
const epoch = 'epoch.conformance';

/** A real DeviceSession on a welcomed epoch; `sent` keeps every envelope in transport order. */
function session(engine: ConnectorEngine) {
  const sent: DeviceEnvelope[] = [];
  const device = new DeviceSession({ credentials: { deviceId, deviceCredential: 'fixture-credential', protocolVersion: 'aimo/v1', channelUrl: 'wss://cloud.fixture/connector/v1/channel' }, cloudUrl: 'https://cloud.fixture', connectorInstanceId: '6f1f5d0e-2a57-4d8e-9a53-0d5c1c8e7a01', engine }, text => sent.push(JSON.parse(text)));
  device.welcome({ schemaVersion: 'aimo/handshake/v1', kind: 'welcome', deviceId, protocolVersion: 'aimo/v1', connectionEpoch: epoch, heartbeatIntervalMs: 15_000, maxMessageBytes: 4 * 1024 * 1024, serverTime: new Date().toISOString() });
  const submit = (payload: ExecutionSubmit) => device.receive(JSON.stringify(assertContract('DeviceEnvelope', { schemaVersion: 'aimo/v1', commandId: 'command.submit', connectionEpoch: epoch, kind: 'execution.submit', sentAt: new Date().toISOString(), expiresAt: payload.deadlineUtc, payload })));
  return { device, sent, submit };
}
const forExecution = (sent: DeviceEnvelope[], executionId: string) => sent.filter(envelope => {
  const payload = envelope.payload as Record<string, any>;
  return (payload.executionId ?? payload.snapshot?.executionId) === executionId;
});

test('H4 provider conformance: a fresh submission emits a receipt, a dispatch intent and a Router-evidenced result in that order', async t => {
  // The fixed fixture carries a fixed deadline; time is placed just before it so the same bytes are admissible.
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-09-05T12:04:00.000Z') });
  const h = harness(); const gate = deferred<Record<string, unknown>>(); h.adapter.executeGate = gate;
  const engine = new ConnectorEngine(deviceId, h.journal, h.adapter);
  try {
    const { sent, submit } = session(engine);
    const input = fixture('H4-execution-submit') as ExecutionSubmit;
    await submit(input);
    while (h.adapter.dispatched.length === 0) await new Promise(resolve => setImmediate(resolve));
    const beforeHost = forExecution(sent, input.executionId);
    const receipt = beforeHost.find(envelope => envelope.kind === 'execution.received')!;
    checkConformance('H4-received-not-dispatched', 'DeviceEnvelope', receipt, expectation('H4-receipt-not-host-acceptance'));
    assert.ok(beforeHost.every(envelope => !checkConformance('H4-received-not-dispatched', 'DeviceEnvelope', envelope).terminal), 'Nothing is terminal while the Router has not answered.');
    gate.resolve({ RunId: h.journal.get(input.executionId)!.snapshot.routerRunId, Status: 'Succeeded', Success: true, ErrorCode: '', ErrorDetail: '', Summary: 'Available targets inspected.', CompilationPhase: 'None', CompileSucceeded: false, CompileDiagnostics: [], Effects: null, TargetInfo: null, Warnings: [], Payload: null });
    await engine.drain();
    const stream = forExecution(sent, input.executionId);
    const meanings = checkExecutionStream('H4-received-not-dispatched', stream);
    assert.deepEqual(meanings.map(meaning => meaning.layer), stream.map(envelope => envelope.kind === 'execution.received' ? 'receipt' : 'execution'));
    const result = stream.at(-1)!;
    assert.equal(result.kind, 'execution.result');
    checkConformance('H4-result-ack-loss', 'DeviceEnvelope', result, { terminal: true, outcome: 'succeeded', hostEvidence: 'router_response', complete: true });
  } finally { h.close(); }
});

/** A deliberately broken provider: it reports its durable receipt as a finished host success. */
class ReceiptIsSuccessEngine extends ConnectorEngine {
  readonly fabricated: EngineEvent[] = [];
  override async submit(value: unknown, expiresAt?: string, stillCurrent?: () => boolean) {
    const receipt = await super.submit(value, expiresAt, stillCurrent);
    const row = this.journal.get(receipt.executionId)!;
    const event: EngineEvent = { kind: 'execution.result', payload: { snapshot: { ...row.snapshot, dispatchState: 'terminal', outcome: 'succeeded', resultCompleteness: 'complete' }, report: null, sourceEvidence: 'not_dispatched' } };
    this.fabricated.push(event);
    try { this.onEvent(event); } catch { /* Like the real engine, a refused send does not undo admission. */ }
    return receipt;
  }
}

test('H4 injected receipt-as-success violation is rejected by the shared conformance check', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-09-05T12:04:00.000Z') });
  const h = harness(); h.adapter.prepareGate = deferred<void>(); // The Router is never asked.
  const broken = new ReceiptIsSuccessEngine(deviceId, h.journal, h.adapter);
  try {
    const { sent, submit } = session(broken);
    const input = fixture('H4-execution-submit') as ExecutionSubmit;
    await submit(input);
    assert.equal(h.adapter.dispatched.length, 0);
    // What the broken provider would put on the wire if nothing guarded its send.
    const onWire = [...forExecution(sent, input.executionId), ...broken.fabricated.map(event => ({ schemaVersion: 'aimo/v1', commandId: 'command.submit', connectionEpoch: epoch, kind: event.kind, sentAt: new Date().toISOString(), payload: event.payload }))];
    assert.throws(() => checkExecutionStream('H4-received-not-dispatched', onWire), ConformanceViolation);
    assert.throws(() => checkConformance('H4-received-not-dispatched', 'DeviceEnvelope', onWire.at(-1)), /not dispatched cannot claim host success/);
    // The production transport refuses to carry it: only the honest receipt left this Connector.
    const actual = forExecution(sent, input.executionId);
    assert.deepEqual(actual.map(envelope => envelope.kind), ['execution.received']);
    checkConformance('H4-received-not-dispatched', 'DeviceEnvelope', actual[0], expectation('H4-receipt-not-host-acceptance'));
    h.adapter.prepareGate.resolve();
    await broken.drain();
  } finally { h.close(); }
});

test('H6-no-file-success: a successful report without output files uploads nothing and carries no artifact refs', async () => {
  const h = harness();
  try {
    const { sent, submit } = session(new ConnectorEngine(deviceId, h.journal, h.adapter));
    const input = mergePatch(fixture('H4-execution-submit'), { executionId: 'execution.no-file', deadlineUtc: new Date(Date.now() + 60_000).toISOString() }) as ExecutionSubmit;
    const { executionDigest } = await import('@aimo/contracts/executor');
    input.requestDigest = await executionDigest(input);
    await submit(input);
    while (!forExecution(sent, input.executionId).some(envelope => envelope.kind === 'execution.result')) await new Promise(resolve => setImmediate(resolve));
    const result = forExecution(sent, input.executionId).find(envelope => envelope.kind === 'execution.result')!;
    checkConformance('H6-no-file-success', 'DeviceEnvelope', result, { terminal: true, outcome: 'succeeded', complete: true, hostEvidence: 'router_response' });
    const payload = result.payload as { snapshot: { artifactRefs: unknown[] }; report: { dataArtifactRef?: unknown } };
    assert.deepEqual(payload.snapshot.artifactRefs, []); assert.equal(payload.report.dataArtifactRef, undefined);
    assert.equal(h.adapter.artifacts.outputs.length, 0, 'No file was invented for a file-less success.');
  } finally { h.close(); }
});
