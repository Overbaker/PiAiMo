// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AiMoSessionService } from '../src/sessions.js';
import { credentialHash } from '../src/auth.js';
import { CloudError, id } from '../src/store.js';
import { actor, ManagedPiFactory } from './support/round2.js';
import { readWorkerConfiguration } from '../src/subagents/config.js';

test('worker response model rules accept only configured providers and static aliases', t => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-worker-response-rules-')); t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'workers.json');
  const base = { revision: 'rules-v1', allowed: [{ provider: 'openai-codex', id: 'gpt-5.6-sol' }] };
  const load = (value: unknown) => { writeFileSync(path, JSON.stringify(value)); return readWorkerConfiguration(path); };
  const configured = load({ ...base, responseModelRules: [{ provider: 'openai-codex', aliases: { 'gpt-5.6-sol': 'gpt-5.6-sol' } }] });
  assert.deepEqual(configured?.responseModelRules, [{ provider: 'openai-codex', aliases: { 'gpt-5.6-sol': 'gpt-5.6-sol' } }]);
  assert.throws(() => load({ ...base, responseModelRules: [{ provider: 'openai-codex', url: 'https://not-allowed.invalid' }] }), /worker_response_model_rule_invalid/);
  assert.throws(() => load({ ...base, responseModelRules: [{ provider: 'antigravity' }] }), /worker_response_model_provider_not_allowed/);
  assert.throws(() => load({ ...base, responseModelRules: [{ provider: 'openai-codex', aliases: { raw: 'not-configured' } }] }), /worker_response_model_alias_not_allowed/);
});

test('worker fast and locked models outside the service set fail before the parent Pi opens', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-worker-policy-'));
  const pi = new ManagedPiFactory();
  const permitted = { provider: 'fixture', id: 'fast-one' };
  const unavailable = { provider: 'fixture', id: 'not-configured' };
  const service = new AiMoSessionService({
    dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:1', piFactory: pi,
    accounts: [{ principalId: actor.principalId, accountName: actor.principalId, displayName: actor.principalId, credentialHash: credentialHash('test-only') }],
    workers: { policy: { allowed: [permitted], fastModel: permitted, aliases: { quick: permitted }, revision: 'test' } },
  });
  t.after(async () => { await service.close(); rmSync(directory, { recursive: true, force: true }); });
  const project = service.createProject(actor, 'Worker policy');
  const conversation = service.createConversation(actor, project.projectId, { title: 'Reject invalid worker selection' });
  const base = { intent: 'Plan without spending a parent request.', boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] };

  for (const workerConfig of [{ fastModel: unavailable }, { lockedModel: unavailable }]) {
    assert.throws(() => service.submit(actor, conversation.conversationId, { ...base, clientRequestId: id(), workerConfig }),
      error => error instanceof CloudError && error.error.code === 'worker_model_not_allowed');
  }
  assert.equal(pi.opens, 0);
  assert.equal(service.store.all('run').length, 0);
  assert.equal(service.store.all('request').length, 0);
});

test('a configured alias remains usable within a narrowed allowed set', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-worker-policy-alias-'));
  const pi = new ManagedPiFactory();
  const permitted = { provider: 'fixture', id: 'fast-one' };
  const service = new AiMoSessionService({
    dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:1', piFactory: pi,
    accounts: [{ principalId: actor.principalId, accountName: actor.principalId, displayName: actor.principalId, credentialHash: credentialHash('test-only') }],
    workers: { policy: { allowed: [permitted], aliases: { quick: permitted }, revision: 'test' } },
  });
  t.after(async () => { await service.close(); rmSync(directory, { recursive: true, force: true }); });
  const project = service.createProject(actor, 'Worker alias');
  const conversation = service.createConversation(actor, project.projectId, { title: 'Configured worker alias' });
  const intent = {
    clientRequestId: id(), intent: 'Use a configured alias.', boardId: project.defaultBoardId, expectedBoardRevision: 0,
    inputArtifactRefs: [], selectionRefs: [], annotations: [], workerConfig: { allowedModels: [permitted], fastModel: 'quick', lockedModel: 'quick' },
  };
  const accepted = service.submit(actor, conversation.conversationId, intent);
  service.options.workers!.policy.allowed = [];
  assert.equal(service.submit(actor, conversation.conversationId, intent).runId, accepted.runId, 'an accepted identical request replays before current policy validation');
  assert.equal(pi.opens, 0, 'receipt replay does not start an extra parent request');
  service.options.workers!.policy.allowed = [permitted];
  const deadline = Date.now() + 5000;
  while (pi.opens === 0 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(pi.opens, 1, 'valid policy reaches the ordinary parent path');
});
