// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { getCurrentTools } from '@earendil-works/pi-ai/utils/transcript';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream, type AssistantMessage } from '@earendil-works/pi-ai';
import { EmbeddedPi } from '../src/pi.js';
import { actor, eventually, newTask, serviceAt } from './support/round2.js';
import { id } from '../src/store.js';

test('the real Pi tool loop publishes a reusable parameter program and its materialized code', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-pi-program-')); const costs = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }; let turn = 0; let published: any;
  const reply = (content: AssistantMessage['content'], stopReason: 'stop' | 'toolUse') => {
    const message: AssistantMessage = { role: 'assistant', content, stopReason, api: 'openai-completions', provider: 'program-test', model: 'fixture', timestamp: Date.now(), usage: { ...costs, totalTokens: 0, cost: { ...costs, total: 0 } } };
    const stream = createAssistantMessageEventStream(); stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason: stopReason, message }); return stream;
  };
  const runtime = await ModelRuntime.create({ authPath: join(directory, 'auth.json'), modelsPath: null, modelsStorePath: join(directory, 'models.json'), allowModelNetwork: false, refreshOnCreate: false });
  // This script tests publication receipts across turns, so leave room for the full production tool catalog.
  runtime.registerProvider('program-test', { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only', models: [{ id: 'fixture', name: 'Program publisher fixture', reasoning: false, input: ['text'], cost: costs, contextWindow: 131072, maxTokens: 2048 }], streamSimple: (_model, context) => {
    const call = (name: string, args: Record<string, unknown>) => reply([{ type: 'toolCall', id: id(), name, arguments: args }], 'toolUse');
    if (++turn === 1) { assert.ok(getCurrentTools(context.messages)?.some(tool => tool.name === 'aimo_create_program')); return call('aimo_create_program', { title: 'Reusable height', lane: 'CSharpCode', template: 'var height = {{aimo:height}};', parameters: [{ name: 'height', label: 'Height', type: 'number', default: 3, unit: 'm', minimum: 1, maximum: 30 }] }); }
    if (turn === 2) { const result = context.messages.findLast(message => message.role === 'toolResult'); assert.ok(result?.role === 'toolResult'); published = JSON.parse(result.content.filter(part => part.type === 'text').map(part => part.text).join('')); assert.ok(published.programRef, JSON.stringify(published)); return call('aimo_complete', { summary: 'Reusable code program published; no host execution requested.', artifactRefs: [published.programRef, published.codeArtifactRef] }); }
    return reply([{ type: 'text', text: '参数程序已保存。' }], 'stop');
  } });
  const service = serviceAt(join(directory, 'data'), new EmbeddedPi({ provider: 'program-test', model: 'fixture', modelRuntime: runtime }), true);
  try {
    const task = newTask(service); const receipt = service.submit(actor, task.conversation.conversationId, task.intent);
    await eventually(() => service.getRun(actor, receipt.runId).run.phase === 'terminal', 'Program publisher'); const run = service.getRun(actor, receipt.runId).run;
    assert.equal(run.outcome, 'succeeded', JSON.stringify({ error: run.error, published })); assert.equal(run.artifactRefs.length, 3); assert.equal(service.store.all('execution').length, 0);
    assert.equal(readFileSync(service.artifacts.path(published.codeArtifactRef), 'utf8'), 'var height = 3d;');
    const program = JSON.parse(readFileSync(service.artifacts.path(published.programRef), 'utf8')); assert.equal(program.values.height, 3); assert.equal(service.artifacts.get(published.programRef).sourceRunId, run.runId);
  } finally { await service.close(); rmSync(directory, { recursive: true, force: true }); }
});
