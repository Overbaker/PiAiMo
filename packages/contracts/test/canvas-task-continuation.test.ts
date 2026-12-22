// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assertContract } from '../src/index.js';

const fixtures = JSON.parse(readFileSync(new URL('../protocol/fixtures.json', import.meta.url), 'utf8')) as { valid: Array<{ schema: string; value: Record<string, unknown> }> };
const fixture = (schema: string) => structuredClone(fixtures.valid.find(value => value.schema === schema)!.value);
const without = <T extends object>(value: T, key: keyof T) => { const copy = { ...value }; delete copy[key]; return copy; };

const at = '2026-09-28T00:00:00.000Z';
const origin = { sourceConversationId: 'conversation.one', sourceRunId: 'run.one', boundaryEntryId: 'a1b2c3d4', createdAt: at };

test('drafts carry at most one exact task input beside unchanged artifact references', () => {
  const draft = { intent: '', references: [] };
  assertContract('CanvasAreaDraft', draft);
  assertContract('CanvasAreaDraft', { ...draft, taskInput: { runId: 'run.one', placementId: 'placement-1' } });
  assert.throws(() => assertContract('CanvasAreaDraft', { ...draft, taskInput: { runId: 'run.one' } }));
  assert.throws(() => assertContract('CanvasAreaDraft', { ...draft, taskInput: { runId: 'run.one', placementId: 'p', conversationId: 'c' } }));
  assert.throws(() => assertContract('CanvasAreaDraft', { ...draft, taskInput: [{ runId: 'run.one', placementId: 'p' }] }));
  assert.throws(() => assertContract('CanvasAreaDraft', { ...draft, taskInput: { runId: 'run.one', placementId: ':p' } }));
});

test('lineage requires a boundary for forks and allows none only for a continuation', () => {
  const continued = { sourceRunId: 'run.one', sourceConversationId: 'conversation.one', mode: 'continue', boundaryEntryId: null };
  assertContract('RunLineage', continued);
  assertContract('RunLineage', { ...continued, mode: 'fork', boundaryEntryId: 'a1b2c3d4' });
  assert.throws(() => assertContract('RunLineage', { ...continued, mode: 'fork' }));
  assert.throws(() => assertContract('RunLineage', { ...continued, mode: 'branch' }));
  assert.throws(() => assertContract('RunLineage', { sourceRunId: 'run.one', sourceConversationId: 'conversation.one', mode: 'continue' }));
});

test('transcript boundaries count attempts from one and reject unknown fields', () => {
  const boundary = { startEntryId: 'a1b2c3d4', attempts: 1 };
  assertContract('RunTranscriptBoundary', boundary);
  assertContract('RunTranscriptBoundary', { ...boundary, attempts: 2, lastCompleteTurnEntryId: 'b1b2c3d4', endEntryId: 'c1b2c3d4' });
  assert.throws(() => assertContract('RunTranscriptBoundary', { ...boundary, attempts: 0 }));
  assert.throws(() => assertContract('RunTranscriptBoundary', { ...boundary, startEntryIndex: 3 }));
});

test('conversation summaries keep validating without a fork origin and accept a complete one', () => {
  const summary = { conversationId: 'conversation.two', projectId: 'project.one', title: '分支', createdAt: at, updatedAt: at };
  assertContract('ConversationSummary', summary);
  assertContract('ConversationSummary', { ...summary, forkedFrom: origin });
  for (const key of Object.keys(origin) as Array<keyof typeof origin>) assert.throws(() => assertContract('ConversationSummary', { ...summary, forkedFrom: without(origin, key) }));
  assertContract('InheritedHistoryContext', { forkedFrom: origin, guidance: 'History is reference material.' });
  assert.throws(() => assertContract('InheritedHistoryContext', { forkedFrom: origin, guidance: '' }));
});

test('group placements are a canvas resource kind', () => {
  assertContract('CanvasResourceRef', { kind: 'group', resourceId: 'group-1', label: '未命名容器' });
  assert.throws(() => assertContract('CanvasResourceRef', { kind: 'container', resourceId: 'group-1' }));
});

test('server-produced ancestry validates inside runs, receipts, conversations and run context', () => {
  const lineage = { sourceRunId: 'run.zero', sourceConversationId: 'conversation.zero', mode: 'fork', boundaryEntryId: 'a1b2c3d4' };
  assertContract('RunReceipt', { ...fixture('RunReceipt'), lineage });
  const conversation = fixture('Conversation');
  assertContract('Conversation', { ...conversation, forkedFrom: origin, currentRun: { ...(conversation.currentRun as object), lineage, transcriptBoundary: { startEntryId: 'a1b2c3d4', attempts: 1 } } });
  assert.throws(() => assertContract('RunReceipt', { ...fixture('RunReceipt'), lineage: { ...lineage, boundaryEntryId: null } }));
  assertContract('SessionRunContext', { ...fixture('SessionRunContext'), inheritedHistory: { forkedFrom: origin, guidance: 'History is reference material.' } });
});

test('clients cannot submit server-produced ancestry through request payloads', () => {
  const conversation = fixture('Conversation'), intent = (conversation.currentRun as { frozenInput: Record<string, unknown> }).frozenInput;
  assertContract('RunIntent', { ...intent, previousRunId: 'run.zero' });
  for (const field of ['lineage', 'transcriptBoundary', 'forkedFrom']) assert.throws(() => assertContract('RunIntent', { ...intent, [field]: {} }), field);
  assert.throws(() => assertContract('CreateConversationRequest', { title: '分支', forkedFrom: origin }));
});
