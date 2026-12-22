// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Task 1.3 Web entry point: the Web is the H1/H7 consumer. It parses the same fixed fixtures the
// Cloud provider is checked against and must give them the same acceptance/terminal meaning.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { assertResponse } from '@aimo/contracts/events';
import type { Conversation, ProductEvent, RunReceipt } from '@aimo/contracts/events';
import { checkConformance, handoffSemantics } from '@aimo/contracts/conformance';
import type { HandoffSemantics } from '@aimo/contracts/conformance';
import { EventProjection, runLabel } from '../src/events.js';

const fixtures = JSON.parse(readFileSync(new URL('../../../packages/contracts/protocol/fixtures.json', import.meta.url), 'utf8')) as { valid: Array<{ name: string; value: unknown }> };
const registry = JSON.parse(readFileSync(new URL('../../../packages/contracts/protocol/conformance.json', import.meta.url), 'utf8')) as { cases: Array<{ name: string; expect: Partial<HandoffSemantics> }> };
const fixture = <T>(name: string) => structuredClone(fixtures.valid.find(entry => entry.name === name)!.value) as T;
const expectation = (name: string) => registry.cases.find(entry => entry.name === name)!.expect;

test('H1/H7 consumer conformance: an accepted receipt reads as accepted, never as done', () => {
  // Parsed the way the Web parses Cloud responses, then given the shared meaning.
  const receipt = assertResponse<RunReceipt>('RunReceipt', fixture('H1-accepted-not-executed'));
  checkConformance('H1-submit-duplicate', 'RunReceipt', receipt, expectation('H1-receipt-accepted-not-terminal'));
  assert.equal(runLabel(receipt), '已受理');
  assert.notEqual(runLabel(receipt), runLabel({ phase: 'terminal', outcome: 'succeeded' }));
  // The Web label for every non-terminal phase stays distinct from every terminal label.
  const terminal = new Set(['succeeded', 'failed', 'cancelled', 'abandoned'].map(outcome => runLabel({ phase: 'terminal', outcome: outcome as RunReceipt['outcome'] })));
  for (const phase of ['accepted', 'running', 'waiting_input', 'cancelling', 'interrupted', 'recovery_required'] as const) {
    assert.equal(handoffSemantics('RunReceipt', { ...receipt, phase }).terminal, false);
    assert.equal(terminal.has(runLabel({ phase, outcome: null })), false, phase + ' must not read as a finished task');
  }
});

test('H1/H7 consumer conformance: the fixed replay event applies once and a replay is a duplicate', () => {
  const snapshot = { ...fixture<Conversation>('H1-conversation-snapshot'), eventCursor: 0 };
  const event = assertResponse<ProductEvent>('ProductEvent', fixture('H7-event-replay'));
  checkConformance('H7-projection-duplicate', 'ProductEvent', event, expectation('H7-event-not-terminal'));
  const projection = new EventProjection(snapshot);
  assert.equal(projection.accept(event), 'applied');
  assert.equal(projection.accept(event), 'duplicate');
  assert.equal(projection.accept({ ...event, eventId: 'event.replayed' }), 'duplicate', 'A replayed sequence is not new state.');
  assert.equal(projection.cursor, event.sequence);
});
