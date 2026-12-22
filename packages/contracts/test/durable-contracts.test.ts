// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { assertContract, assertResponse, routeRegistry } from '../src/index.js';
import * as web from '../src/web.js';
import type { SchemaName } from '../src/index.js';

const time = '2026-10-07T12:00:00.000Z';
const refresh = { snapshotId: 'snapshot.one', contentHash: 'sha256:' + 'a'.repeat(64), changes: { added: ['target.new'], removed: [], replaced: [] } };
const progress = { executionId: 'execution.one', stage: 'running', elapsedMs: 10000, lastObservedAt: time, uiThread: 'busy' };
const envelope = { schemaVersion: 'aimo/events/v1', eventId: 'conversation.one:d:snapshot:1:snapshot.refreshed', conversationId: 'conversation.one', sequence: 1, occurredAt: time };
const events = [
  { ...envelope, eventId: 'execution.one:p:1', type: 'execution.progress', executionId: 'execution.one', payload: progress },
  { ...envelope, type: 'execution.cancel_requested', executionId: 'execution.one', payload: { executionId: 'execution.one', cancelState: 'requested' } },
  { ...envelope, type: 'snapshot.refreshed', payload: refresh },
  { ...envelope, type: 'conversation.runtime', payload: { conversationId: 'conversation.one', runtime: 'durable-1', frozen: false, extensions: ['aimo-core'] } },
];

test('Durable events are strict for producers and additive for both consumer boundaries', () => {
  for (const event of events) {
    assert.equal(assertContract('ProductEvent', event), event);
    assert.equal(web.assertContract('ProductEvent', event), event);
    const extended = { ...event, futureEnvelope: true, payload: { ...event.payload, futurePayload: true } };
    assert.equal(assertResponse('ProductEvent', extended), extended);
    assert.equal(web.assertResponse('ProductEvent', extended), extended);
    assert.throws(() => assertContract('ProductEvent', extended));
    assert.throws(() => web.assertContract('ProductEvent', extended));
  }
});

test('Durable events reject identity substitution and do not elevate a cancellation request', () => {
  const invalid = [
    { ...events[0], executionId: 'execution.other' },
    { ...events[1], payload: { executionId: 'execution.one', cancelState: 'already_settled' } },
    { ...events[1], payload: { executionId: 'execution.one', cancelState: 'cancelled' } },
    { ...events[3], payload: { conversationId: 'conversation.other', runtime: 'durable-1', frozen: false } },
    { ...events[3], payload: { conversationId: 'conversation.one', runtime: 'durable-2', frozen: false } },
    { ...events[0], payload: { ...progress, elapsedMs: -1 } },
    { ...events[0], payload: { ...progress, uiThread: 'cancelled' } },
    { ...events[0], payload: { ...progress, lastObservedAt: 'yesterday' } },
  ];
  for (const event of invalid) {
    for (const boundary of [assertContract, assertResponse, web.assertContract, web.assertResponse]) assert.throws(() => boundary('ProductEvent', event));
  }
});

test('profiles require revisions and a unique ordered selection with aimo-core first', () => {
  for (const boundary of [assertContract, web.assertContract]) {
    boundary('ExtensionProfileUpdate', { expectedRevision: 0, extensions: ['aimo-core', 'design-workflows'] });
    for (const value of [
      { extensions: ['aimo-core'] }, { expectedRevision: -1, extensions: ['aimo-core'] },
      { expectedRevision: 0, extensions: [] }, { expectedRevision: 0, extensions: ['design-workflows', 'aimo-core'] },
      { expectedRevision: 0, extensions: ['aimo-core', 'aimo-core'] }, { expectedRevision: 0, extensions: ['aimo-core'], administrator: true },
    ]) assert.throws(() => boundary('ExtensionProfileUpdate', value));
  }
});

test('settings allow an explicit formalSpecs opt-in with the existing revision and approval fields', () => {
  for (const boundary of [assertContract, web.assertContract]) {
    boundary('ProjectSettings', { revision: 0, approvalMode: 'ask' });
    boundary('ProjectSettings', { revision: 0, approvalMode: 'ask', formalSpecs: false });
    boundary('ProjectSettingsUpdate', { expectedRevision: 0, approvalMode: 'ask', formalSpecs: true });
    boundary('ProjectSettingsUpdate', { expectedRevision: 0, approvalMode: 'ask' });
    assert.throws(() => boundary('ProjectSettingsUpdate', { expectedRevision: 0 }));
    assert.throws(() => boundary('ProjectSettingsUpdate', { expectedRevision: 0, formalSpecs: true }));
    assert.throws(() => boundary('ProjectSettingsUpdate', { expectedRevision: 0, approvalMode: 'ask', formalSpecs: 'true' }));
  }
});

test('runtime fields preserve legacy DTOs and require the defined types when present', () => {
  const conversation = { conversationId: 'conversation.one', projectId: 'project.one', title: 'Task', createdAt: time, updatedAt: time, messages: [], currentRun: null, eventCursor: 0 };
  for (const boundary of [assertContract, web.assertContract]) {
    boundary('Conversation', conversation);
    for (const runtime of ['legacy-0.85', 'durable-1']) boundary('Conversation', { ...conversation, runtime, frozen: true });
    assert.throws(() => boundary('Conversation', { ...conversation, runtime: 'durable-2' }));
    assert.throws(() => boundary('Conversation', { ...conversation, frozen: 'false' }));
  }
});

test('refresh and cancel routes declare authenticated requests and bounded response contracts', () => {
  const expected = [
    ['updateProjectExtensionProfile', 'PUT', '/api/v1/projects/{projectId}/extension-profile', 'ExtensionProfileUpdate', 'ExtensionProfile', 200],
    ['updateConversationExtensions', 'PUT', '/api/v1/conversations/{conversationId}/extensions', 'ExtensionProfileUpdate', 'ConversationExtensions', 200],
    ['refreshConversationSnapshot', 'POST', '/api/v1/conversations/{conversationId}/snapshot/refresh', 'SnapshotRefreshRequest', 'SnapshotRefreshResult', 200],
    ['cancelExecution', 'POST', '/api/v1/executions/{executionId}/cancel', 'CancelRequest', 'ExecutionCancellation', 202],
  ];
  for (const [id, method, path, requestSchema, responseSchema, status] of expected) {
    const route = routeRegistry.find(route => route.operationId === id)!;
    assert.deepEqual([route.method, route.path, route.requestSchema, route.responseSchema, route.successStatus, route.auth], [method, path, requestSchema, responseSchema, status, 'session']);
  }
  for (const [name, value] of [['SnapshotRefreshRequest', { reason: 'User refresh' }], ['SnapshotRefreshResult', refresh], ['ExecutionCancellation', { executionId: 'execution.one', cancelState: 'already_settled' }]] as const) {
    assertContract(name as SchemaName, value);
    web.assertContract(name as SchemaName, value);
  }
  assert.throws(() => assertContract('SnapshotRefreshResult', { ...refresh, contentHash: 'unhashed' }));
});

test('producer and web validators reject inherited property names in closed shapes', () => {
  const login = { returnTo: '/project' };
  for (const boundary of [assertContract, web.assertContract]) boundary('GoogleLoginStart', login);
  for (const key of ['toString', 'valueOf', 'hasOwnProperty']) {
    const value = { ...login, [key]: 'undeclared' };
    for (const boundary of [assertContract, web.assertContract]) assert.throws(() => boundary('GoogleLoginStart', value));
  }
});
