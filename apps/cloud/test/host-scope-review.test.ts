// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxProvider, fauxAssistantMessage, type FauxResponseStep } from '@earendil-works/pi-ai/providers/faux';
import { assertContract, type ScopeDecisionSource, type WorkingSetProposal } from '@aimo/contracts';
import type { WorkerModelPolicy } from '@aimo/agent-orchestrator';
import { AimoScopeResultSchema, validateHostInput } from '@aimo/host-api';
import { createCodexDecisionPort, codexDecisionPrompt } from '../src/decisions/codex.js';
import { parseDecisionsConfiguration, createJevPort } from '../src/decisions/jev.js';
import { reviewScope, type ScopeReviewState } from '../src/host/scope-review.js';
import { SessionQuestionService, type HostQuestionRecord } from '../src/host/question-service.js';
import { context, deferred, interactionFixture, value } from './host-interaction-fixture.js';

const state: ScopeReviewState = { latestRequest: 'Edit the pavilion model.',
  changes: [{ displayName: 'Pavilion', targetKind: 'Rhino', documentKind: 'RhinoDocument', role: 'editable', op: 'add', observed: true, created: false }], currentScope: [] };
const policy: WorkerModelPolicy = { revision: 'scope-test', allowed: [{ provider: 'faux-scope', id: 'fast' }],
  presets: { quick: { model: { provider: 'faux-scope', id: 'fast' } } }, tiers: { fast: 'quick' } };

function port(response: FauxResponseStep, available = true) {
  const faux = fauxProvider({ provider: 'faux-scope', models: [{ id: 'fast' }] });
  const models = createModels(); models.setProvider(faux.provider); faux.setResponses([response]);
  return createCodexDecisionPort(parseDecisionsConfiguration({ timeoutMs: 50 }), { policy,
    runtime: async () => ({ getModel: models.getModel.bind(models), hasConfiguredAuth: () => available,
      completeSimple: models.completeSimple.bind(models) }),
  });
}

test('YOLO accepts observed editable additions and upgrades, persists its source, and refuses unobserved targets', async () => {
  const f = interactionFixture(async () => { assert.fail('YOLO must not consult automatic review'); });
  try {
    f.setMode('yolo'); f.observed.add(f.refs[0]!);
    const added = value(await f.scope.propose(context, { expectedRevision: 0, changes: [{ targetRef: f.refs[0]!, role: 'editable', op: 'add' }] }));
    assert.equal(added.result.decision, 'accepted'); assert.deepEqual(added.result.decisionSource, { source: 'yolo' });
    assertContract('ConversationWorkingSet', f.working.read());
    assert.deepEqual(f.store.get<WorkingSetProposal>('working_set_proposal', added.proposalId)?.decisionSource, { source: 'yolo' });
    value(await f.scope.propose(context, { expectedRevision: 1, changes: [{ targetRef: f.refs[0]!, role: 'reference', op: 'add' }] }));
    const upgraded = value(await f.scope.propose(context, { expectedRevision: 2, changes: [{ targetRef: f.refs[0]!, role: 'editable', op: 'add' }] }));
    assert.equal(upgraded.result.decision, 'accepted');
    const before = f.store.all('host_scope_proposal');
    const unknown = await f.scope.propose(context, { expectedRevision: 3, changes: [{ targetRef: f.refs[1]!, role: 'editable', op: 'add' }] });
    assert.equal(unknown.ok, false); if (!unknown.ok) assert.equal(unknown.error.code, 'target_unknown');
    assert.deepEqual(f.store.all('host_scope_proposal'), before);
  } finally { f.close(); }
});

test('ask accepts a confident Codex faux review and retains model, confidence and latency in records and scope', async () => {
  const decide = port(fauxAssistantMessage('{"option":"approve","confidence":0.96}'));
  const f = interactionFixture(() => reviewScope(decide, state));
  try {
    f.observed.add(f.refs[0]!);
    const accepted = value(await f.scope.propose(context, { expectedRevision: 0, changes: [{ targetRef: f.refs[0]!, role: 'editable', op: 'add' }] }));
    assert.equal(accepted.result.decision, 'accepted');
    const source = accepted.result.decisionSource;
    assert.equal(source?.source, 'auto_review');
    assert.ok(source && source.source === 'auto_review');
    assert.equal(source.model, 'faux-scope/fast'); assert.equal(source.confidence, 0.96); assert.ok(source.latencyMs >= 0);
    assert.deepEqual(value(await f.scope.read(context)).decisionSource, source);
    assert.deepEqual(f.store.get<{ decisionSource: ScopeDecisionSource }>('host_scope_proposal', accepted.proposalId)?.decisionSource, source);
    assert.deepEqual(f.store.get<WorkingSetProposal>('working_set_proposal', accepted.proposalId)?.decisionSource, source);
    assertContract('WorkingSetProposal', f.store.get('working_set_proposal', accepted.proposalId));
    assertContract('ConversationWorkingSet', f.working.read());
  } finally { f.close(); }
});

test('pending and rejected proposals never inherit the previous accepted proposal’s source', async () => {
  const f = interactionFixture();
  try {
    f.setMode('yolo'); f.observed.add(f.refs[0]!); f.observed.add(f.refs[1]!);
    value(await f.scope.propose(context, { expectedRevision: 0, changes: [{ targetRef: f.refs[0]!, role: 'editable', op: 'add' }] }));
    f.setMode('ask');
    const proposal = value(await f.scope.propose(context, { expectedRevision: 1, changes: [{ targetRef: f.refs[1]!, role: 'editable', op: 'add' }] }));
    assert.equal(proposal.result.decision, 'pending_user'); assert.equal(proposal.result.decisionSource, undefined);
    const rejected = value(await f.scope.apply(context, { proposalId: proposal.proposalId, expectedRevision: proposal.expectedRevision, decision: 'rejected' }));
    assert.equal(rejected.decisionSource, undefined);
    assert.deepEqual(value(await f.scope.read(context)).decisionSource, { source: 'yolo' });
  } finally { f.close(); }
});

for (const failure of ['timeout', 'low_confidence', 'ask_person', 'unavailable', 'malformed', 'provider_error'] as const) {
  test(`ask review ${failure} retains the blocking person question and records person acceptance`, async () => {
    const response = failure === 'timeout' ? async () => {
      await new Promise(resolve => setTimeout(resolve, 100)); return fauxAssistantMessage('{"option":"approve","confidence":1}');
    } : failure === 'provider_error' ? fauxAssistantMessage('failed', { stopReason: 'error' })
      : fauxAssistantMessage(failure === 'malformed' ? 'bad json' : JSON.stringify({ option: failure === 'ask_person' ? 'ask_person' : 'approve', confidence: failure === 'low_confidence' ? 0.4 : 1 }));
    const decide = port(response, failure !== 'unavailable');
    const f = interactionFixture(() => reviewScope(decide, state));
    try {
      f.observed.add(f.refs[0]!);
      const proposal = value(await f.scope.propose(context, { expectedRevision: 0, changes: [{ targetRef: f.refs[0]!, role: 'editable', op: 'add' }] }));
      assert.equal(proposal.result.decision, 'pending_user'); assert.deepEqual(proposal.result.entries, []);
      const opened = deferred<HostQuestionRecord>();
      const questions = new SessionQuestionService(f.store, f.authority, f.gate, { opened: async (_context, record) => { opened.resolve(record); }, deliver: async () => {} }, f.scope);
      const pending = questions.ask(context, { questions: [{ id: 'scope', kind: 'scope', prompt: 'Allow editing the pavilion?', options: ['accept', 'reject'],
        proposalId: proposal.proposalId, expectedScopeRevision: proposal.expectedRevision }] });
      const question = await opened.promise;
      value(await questions.answer(context, { requestId: question.requestId, expectedRevision: question.revision, answers: [{ id: 'scope', answer: 'accept' }] }));
      value(await pending);
      assert.deepEqual(value(await f.scope.read(context)).decisionSource, { source: 'person' });
      assert.deepEqual(f.store.get<{ decisionSource: ScopeDecisionSource }>('host_scope_proposal', proposal.proposalId)?.decisionSource, { source: 'person' });
    } finally { f.close(); }
  });
}

test('review approval cannot persist after observation, device access, project access, scope revision, or abort changes', async () => {
  for (const change of ['observation', 'device', 'project', 'revision', 'abort'] as const) {
    const entered = deferred(), release = deferred<ScopeDecisionSource>();
    const f = interactionFixture(async () => { entered.resolve(); return release.promise; });
    try {
      f.observed.add(f.refs[0]!);
      const controller = new AbortController();
      const pending = f.scope.propose({ ...context, signal: controller.signal }, { expectedRevision: 0, changes: [{ targetRef: f.refs[0]!, role: 'editable', op: 'add' }] });
      await entered.promise;
      if (change === 'observation') f.observed.clear();
      if (change === 'project') f.revoke();
      if (change === 'device') f.authority.device = () => ({ ok: false, error: { code: 'unauthorized', message: 'Revoked' } });
      if (change === 'revision') f.working.update({ expectedRevision: 0, entries: [], routingMode: 'auto' });
      if (change === 'abort') controller.abort();
      const before = f.store.all('host_scope_proposal');
      release.resolve({ source: 'auto_review', model: 'faux-scope/fast', confidence: 1, latencyMs: 1 });
      const refused = await pending;
      assert.equal(refused.ok, false, change); assert.deepEqual(f.working.read().entries, []);
      assert.deepEqual(f.store.all('host_scope_proposal'), before);
    } finally { f.close(); }
  }
});

test('scope review minimizes nested fields and paths, bounds strings and refuses unseen or truncated proposals', async () => {
  const configuration = parseDecisionsConfiguration({});
  const prompt = codexDecisionPrompt(configuration, 'scope_review', { ...state, path: '/private/top', opaqueHandle: 'secret',
    changes: [{ ...state.changes[0], displayName: '/private/Pavilion.3dm', opaqueHandle: 'secret', targetRef: 'target:secret' }],
    latestRequest: 'Edit C:\\private\\Pavilion.3dm target:secret ' + 'x'.repeat(3000),
    currentScope: [{ displayName: 'Reference', role: 'reference', targetKind: 'Rhino', documentKind: 'RhinoDocument', path: '/private/path', opaqueHandle: 'secret' }],
  }, ['approve', 'ask_person']);
  assert.ok(!prompt.user.includes('secret')); assert.ok(!prompt.user.includes('private')); assert.ok(!prompt.user.includes('opaqueHandle'));
  const minimized = JSON.parse(prompt.user) as ScopeReviewState;
  assert.equal(minimized.latestRequest.length, 2048); assert.equal(minimized.currentScope[0]?.role, 'reference');
  const decide = port(fauxAssistantMessage('{"option":"approve","confidence":1}'));
  assert.equal(await reviewScope(decide, { ...state, changes: [{ ...state.changes[0]!, observed: false, created: false }] }), undefined);
  assert.equal(await reviewScope(decide, { ...state, changes: Array.from({ length: 51 }, () => state.changes[0]!) }), undefined);
  const jev = createJevPort(configuration, 'fixture-key', (async () => { assert.fail('Scope review must use the Codex decision port'); }) as typeof fetch);
  assert.equal(await reviewScope(jev, state), undefined);
});

test('scope provenance is additive and requires complete, valid review metadata at both contract boundaries', () => {
  for (const decisionSource of [{ source: 'person' }, { source: 'yolo' }, { source: 'auto_review', model: 'faux/fast', confidence: 0.95, latencyMs: 12 }]) {
    validateHostInput(AimoScopeResultSchema, { revision: 1, entries: [], decisionSource });
    assertContract('ConversationWorkingSet', { conversationId: 'conversation', revision: 1, routingMode: 'auto', entries: [], updatedAt: new Date().toISOString(), decisionSource });
  }
  for (const decisionSource of [{ source: 'auto_review' }, { source: 'unknown' }, { source: 'yolo', model: 'unexpected' },
    { source: 'auto_review', model: 'faux/fast', confidence: 2, latencyMs: 12 }, { source: 'auto_review', model: 'faux/fast', confidence: 0.95, latencyMs: -1 }]) {
    assert.throws(() => validateHostInput(AimoScopeResultSchema, { revision: 1, entries: [], decisionSource }));
    assert.throws(() => assertContract('ConversationWorkingSet', { conversationId: 'conversation', revision: 1, routingMode: 'auto', entries: [], updatedAt: new Date().toISOString(), decisionSource }));
  }
});
