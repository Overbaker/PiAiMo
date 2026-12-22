// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { CodingTools } from '@earendil-works/pi-durable/tools';
import { AssistantEntry, ToolTask, type TaskInspection } from '@earendil-works/pi-durable';
import { fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { createAimoCore, manifest } from '../../ext-aimo-core/src/index.js';
import { fakeHost } from '../../ext-aimo-core/test/helpers.js';
import { ConversationComposition } from '../src/composition/index.js';
import { pendingToolName, hasPendingTools, refusePendingTools } from '../src/composition/pending.js';
import { context, memoryHost } from './composition-helpers.js';
import { createConversationEnvironment, LocalDirectoryRunner } from '../src/index.js';

it('core-only profiles intrinsically retain CodingTools followed by aimo-core and offer exactly 14 tools', async () => {
  const core = createAimoCore(fakeHost(), { codingTools: CodingTools.tools! });
  const host = await memoryHost([{ manifest, extension: core }]);
  const composition = new ConversationComposition(host.registry, () => ['aimo-core']);
  try {
    const conversation = await composition.create(host.harness, { ownership: { kind: 'ownerless' } });
    const names = ['read', 'write', 'edit', 'bash', 'aimo_execute', 'aimo_execution', 'aimo_reload_host', 'aimo_scope', 'aimo_ask', 'aimo_complete', 'aimo_checkpoint', 'aimo_local_agent', 'aimo_mcp', 'codemode'];
    for (let revision = 0; revision < 2; revision++) {
      const agent = await conversation.agent(context);
      assert.deepEqual(agent.extensions.map(extension => extension.name), [CodingTools.name, 'aimo-core']);
      assert.deepEqual(agent.tools.map(tool => tool.name), names);
      await composition.change(conversation, { expectedRevision: revision, extensions: ['aimo-core'] });
    }
    await assert.rejects(composition.change(conversation, { expectedRevision: 2, extensions: [] }), /aimo-core/);
    await assert.rejects(host.registry.uninstall(CodingTools.name, host.harness), /Cannot uninstall/);
    await assert.rejects(host.registry.uninstall('aimo-core', host.harness), /Cannot uninstall/);
  } finally { await host.harness.close(context); }
});

it('pending lookup finds the assistant carrying the call and skips unresolvable or terminal tasks', async () => {
  const host = await memoryHost([{ manifest: { name: 'aimo-core', order: 0, version: '1.0.0' }, extension: { name: 'aimo-core' } }]);
  const composition = new ConversationComposition(host.registry, () => ['aimo-core']);
  try {
    const conversation = await composition.create(host.harness, { ownership: { kind: 'ownerless' } });
    const entry = await conversation.commit(tx => tx.appendEntry(AssistantEntry, conversation.id, {
      model: [
        { role: 'user', content: 'earlier', timestamp: 0 },
        fauxAssistantMessage('no call here'),
        fauxAssistantMessage(fauxToolCall('pending_tool', {}, { id: 'call' })),
      ],
    }), context);
    const task = await conversation.commit(tx => tx.createTask(ToolTask, { assistant: entry.id, callId: 'call' }, { ownership: { kind: 'conversation' } }), context);
    await conversation.commit(async tx => {
      const record = (await tx.task(task))!;
      assert.equal(await pendingToolName(record, id => tx.entry(id)), 'pending_tool');
      assert.equal(await hasPendingTools(tx, [record], new Set(['pending_tool'])), true);
      await assert.rejects(refusePendingTools(tx, conversation.id, new Set(['pending_tool'])), /pending tool call/);
      const unresolved = { ...record, input: { assistant: entry.id, callId: 'missing' } };
      assert.equal(await pendingToolName(unresolved, id => tx.entry(id)), undefined);
      assert.equal(await hasPendingTools(tx, [unresolved], new Set(['pending_tool'])), false);
      assert.equal(await pendingToolName(record, async () => undefined), undefined);
      assert.equal(await pendingToolName({ ...record, input: null }, async () => entry), undefined);
      assert.equal(await pendingToolName({ ...record, state: { status: 'terminal' } } as TaskInspection['record'], async () => entry), undefined);
    }, context);
  } finally { await host.harness.close(context); }
});

it('environment factory and runner are available from the package entry', () => {
  assert.equal(typeof createConversationEnvironment, 'function');
  assert.equal(typeof LocalDirectoryRunner, 'function');
});

it('replacing an intrinsic CodingTools tool requires a declared override', async () => {
  const { validateRegistry } = await import('../src/composition/index.js');
  const core = { manifest, extension: createAimoCore(fakeHost(), { codingTools: CodingTools.tools! }) };
  const read = CodingTools.tools!.find(tool => tool.name === 'read')!;
  const replacement = (overrides?: { tools: string[] }) => ({
    manifest: { name: 'reader', version: '1.0.0', order: 10, dependsOn: ['aimo-core'], ...(overrides ? { overrides } : {}) },
    extension: { name: 'reader', tools: [read] },
  });
  assert.throws(() => validateRegistry([core, replacement()]), /Undeclared tools collision: read/);
  assert.deepEqual(validateRegistry([core, replacement({ tools: ['read'] })]).map(entry => entry.manifest.name), ['aimo-core', 'reader']);
});
