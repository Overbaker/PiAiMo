// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import { AiMoSessionService } from '../src/sessions.js';
import { credentialHash } from '../src/auth.js';
import { id } from '../src/store.js';

const provider = 'design-method-fixture'; const modelId = 'scripted-method-reader';
const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const cases = [
  { id: 'sparse', resource: 'intent', resourceTrigger: /plausible stated floor height/, response: 'Use a reversible provisional 3.6 m floor-height assumption and produce an editable courtyard massing now; leave the dimension exposed for revision.' },
  { id: 'local', resource: 'intent', resourceTrigger: /local entrance revision, preserve the approved overall geometry/, response: 'Enter directly at the requested entrance change, preserve the approved massing and unrelated parameters, and avoid a mandatory research or variant stage.' },
  { id: 'reference', resource: 'intent', resourceTrigger: /Perspective imagery rarely establishes exact dimensions/, response: 'Observed: a tall bar joins a lower horizontal volume around a through-gap. Unknown: exact dimensions and hidden rear geometry. Use transparent provisional dimensions only.' },
  { id: 'blank', resource: 'iteration', resourceTrigger: /blank or clipped preview first raises a display, capture or framing question/, response: 'Check display visibility, capture settings and framing first. Do not remodel geometry merely because the preview is blank.' },
  { id: 'entrance', resource: 'iteration', resourceTrigger: /For an entrance annotation, preserve the approved massing and unrelated parameters/, response: 'Recess only the marked entrance by 1.2 m, preserve the continuous eave and every unmarked part, and explain before broadening scope.' },
  { id: 'satisfied', resource: 'iteration', resourceTrigger: /Do not add an unnecessary correction/, response: 'The first result is approved, so save and deliver the current editable version without another design change.' },
] as const;

test('real publication drives adaptive design-method branches without fixed stages or hidden execution', { timeout: 30_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-design-methods-'));
  const runtime = await ModelRuntime.create({ authPath: join(directory, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
  const turns = new Map<string, number>(); const calls = new Map<string, string[]>();
  runtime.registerProvider(provider, { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only',
    models: [{ id: modelId, name: modelId, reasoning: false, input: ['text'], cost, contextWindow: 32768, maxTokens: 1024 }],
    streamSimple: (_model, context) => {
      const serialized = JSON.stringify(context.messages); const scenario = cases.find(value => serialized.includes('[scenario:' + value.id + ']'));
      assert.ok(scenario, 'fixture scenario marker remains in the real Pi context');
      const turn = (turns.get(scenario.id) ?? 0) + 1; turns.set(scenario.id, turn);
      const stream = createAssistantMessageEventStream();
      const reply = (content: any[], stopReason: 'stop' | 'toolUse' = 'stop') => {
        const message = { role: 'assistant' as const, content, api: 'openai-completions' as const, provider, model: modelId, stopReason, timestamp: Date.now(), usage: { input: 2, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: { ...cost, total: 0 } } };
        stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason: stopReason, message });
      };
      const call = (name: string, args: unknown) => { const observed = calls.get(scenario.id) ?? []; observed.push(name); calls.set(scenario.id, observed); reply([{ type: 'toolCall', id: id(), name, arguments: args }], 'toolUse'); };
      if (turn === 1) call('aimo_read_skill', { name: 'aimo-design' });
      else if (turn === 2) {
        assert.match(serialized, /These are methods to select and adapt, not a checklist or required stage sequence/);
        assert.match(serialized, /satisfactory first result does not need an artificial correction/);
        call('aimo_read_skill', { name: 'aimo-design', resource: scenario.resource });
      } else if (turn === 3) {
        assert.match(serialized, scenario.resourceTrigger);
        assert.doesNotMatch(scenario.response, /executed|saved in Rhino|host verified/i);
        call('aimo_complete', { summary: scenario.response, artifactRefs: [] });
      } else if (turn === 4) reply([{ type: 'text', text: scenario.response }]);
      else throw new Error('unexpected extra design-method turn');
      return stream;
    } });
  await runtime.setRuntimeApiKey(provider, 'test-only');
  const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:1', taskProgress: false,
    skillManifest: fileURLToPath(new URL('../../../.aimo-build/skills/manifest.json', import.meta.url)), accounts: [{ principalId: 'method-owner', accountName: 'method-owner', displayName: 'Method owner', credentialHash: credentialHash('test-only') }],
    pi: { provider, model: modelId, modelRuntime: runtime },
  });
  try {
    const login = service.auth.login('method-owner', 'test-only'); const actor = service.auth.authenticate('aimo_session=' + login.sessionId, undefined);
    const project = service.createProject(actor, 'Design method behavior');
    for (const scenario of cases) {
      const conversation = service.createConversation(actor, project.projectId, { title: scenario.id });
      const receipt = service.submit(actor, conversation.conversationId, { clientRequestId: id(), intent: '[scenario:' + scenario.id + '] Apply only the relevant design guidance.', boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
      const deadline = Date.now() + 8000;
      while (service.getRun(actor, receipt.runId).run.phase !== 'terminal') { assert.ok(Date.now() < deadline); await new Promise(resolve => setTimeout(resolve, 10)); }
      const run = service.getRun(actor, receipt.runId).run; assert.equal(run.outcome, 'succeeded', JSON.stringify(run.error));
      const text = service.conversation(actor, conversation.conversationId).messages.filter(message => message.runId === run.runId && message.role === 'assistant').map(message => message.text).join('\n');
      assert.match(text, new RegExp(scenario.response.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
      assert.deepEqual(calls.get(scenario.id), ['aimo_read_skill', 'aimo_read_skill', 'aimo_complete']);
      assert.equal(service.store.all('worker_task').length, 0); assert.equal(service.store.all('execution').length, 0);
    }
    assert.equal(new Set(cases.map(value => value.resource)).size, 2, 'fixtures read only the two relevant resources rather than the whole method library');
  } finally { await service.close(); rmSync(directory, { recursive: true, force: true }); }
});
