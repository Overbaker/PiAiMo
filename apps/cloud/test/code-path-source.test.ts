// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { getCurrentTools } from '@earendil-works/pi-ai/utils/transcript';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream, type AssistantMessage } from '@earendil-works/pi-ai';
import { EmbeddedPi, bundleRef, loadBundle, type PiSession } from '../src/pi.js';
import { candidateSource } from '../src/subagents/bridge.js';
import { id } from '../src/store.js';

const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const files: Record<string, string> = { 'draft.cs': 'return 1;', 'program.cs': 'return {{aimo:height}};' };
const readText = async (path: string) => { const text = files[path]; if (text === undefined) throw new Error('missing ' + path); return text; };

test('code tools save a project sandbox file by path instead of re-emitted text', { timeout: 20_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-code-path-'));
  const codeRef = { artifactId: id(), version: 1 };
  const codeInputs: string[][] = [], programs: Record<string, unknown>[] = [], results: { name: string; isError: boolean; text: string }[] = [];
  let session: PiSession | undefined, turn = 0, error: unknown, descriptions: Record<string, string> = {};
  const reply = (content: AssistantMessage['content'], stopReason: 'stop' | 'toolUse' = 'stop') => {
    const message: AssistantMessage = { role: 'assistant', api: 'openai-completions', provider: 'path-test', model: 'fixture', content, stopReason, timestamp: Date.now(), usage: { ...cost, totalTokens: 0, cost: { ...cost, total: 0 } } };
    const stream = createAssistantMessageEventStream(); stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason: stopReason, message }); return stream;
  };
  const call = (name: string, args: Record<string, unknown>) => reply([{ type: 'toolCall', id: 'call-' + turn, name, arguments: args }], 'toolUse');
  try {
    const runtime = await ModelRuntime.create({ authPath: join(directory, 'auth.json'), modelsPath: null, modelsStorePath: join(directory, 'models.json'), allowModelNetwork: false, refreshOnCreate: false });
    runtime.registerProvider('path-test', { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only', models: [{ id: 'fixture', name: 'Path fixture', reasoning: false, input: ['text'], cost, contextWindow: 131072, maxTokens: 2048 }], streamSimple: (_model, context) => {
      try {
        const last = context.messages.at(-1);
        if (last?.role === 'toolResult') results.push({ name: last.toolName, isError: last.isError, text: (last.content[0] as { text?: string }).text ?? '' });
        descriptions = Object.fromEntries((getCurrentTools(context.messages) ?? []).map(tool => [tool.name, tool.description]));
        switch (++turn) {
          case 1: return call('aimo_create_code', { name: 'draft.cs', path: 'draft.cs', orchestration: { mode: 'direct', reason: 'The only code on the critical path.' } });
          case 2: return call('aimo_create_program', { title: 'Height', lane: 'CSharpCode', path: 'program.cs', parameters: [{ name: 'height', label: 'Height', type: 'number', default: 3 }] });
          case 3: return call('aimo_create_code', { name: 'both.cs', content: 'return 2;', path: 'draft.cs' });
          case 4: return call('aimo_create_code', { name: 'none.cs' });
          case 5: return reply([{ type: 'text', text: 'Done.' }]);
          default: throw new Error('Unexpected repeated model turn');
        }
      } catch (caught) { error = caught; return reply([{ type: 'text', text: 'Fixture assertion failed.' }]); }
    } });
    await runtime.setRuntimeApiKey('path-test', 'test-only');
    const bundle = loadBundle();
    session = await new EmbeddedPi({ provider: 'path-test', model: 'fixture', modelRuntime: runtime }).open({ transcriptPath: join(directory, 'history.jsonl'), workingDirectory: directory, bundle,
      workspace: { cwd: directory, tools: [], skills: [], guidance: '', readText },
      callbacks: {
        createCode: async (name, content) => { codeInputs.push([name, content]); return codeRef; },
        createProgram: async request => { programs.push(request as Record<string, unknown>); return { programRef: codeRef, templateRef: codeRef, codeArtifactRef: codeRef }; },
        execute: async () => { throw new Error('No execution in this fixture.'); },
        requestInput: async () => { throw new Error('No user question.'); }, complete: async () => {}, delta() {}, syncHistory() {}, modelTurn() {},
      } });
    await session.prompt('Save the drafts.', { conversationId: id(), runId: id(), agentId: id(), skillBundleRef: bundleRef(bundle), authorizedArtifactRefs: [], frozenInput: { clientRequestId: id(), intent: 'Save.', boardId: id(), expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] } });
    assert.ifError(error); assert.equal(turn, 5);
    assert.deepEqual(codeInputs, [['draft.cs', 'return 1;']]);
    assert.equal(programs.length, 1);
    assert.equal(programs[0]!.template, 'return {{aimo:height}};');
    assert.equal(Object.hasOwn(programs[0]!, 'path'), false, 'the protocol request carries the file text, not the sandbox path');
    assert.deepEqual(results.map(result => [result.name, result.isError]), [['aimo_create_code', false], ['aimo_create_program', false], ['aimo_create_code', true], ['aimo_create_code', true]]);
    assert.match(results[2]!.text, /either content or path/);
    assert.match(results[3]!.text, /content or path/);
    assert.match(descriptions.aimo_create_code!, /only while you have other independent work/);
    assert.match(descriptions.aimo_create_code!, /Pass path/);
  } finally { await session?.abort(); session?.dispose(); rmSync(directory, { recursive: true, force: true }); }
});

test('worker candidates resolve their text from a sandbox path, never both sources', async () => {
  assert.deepEqual(await candidateSource({ name: 'a.cs', path: 'draft.cs', lane: 'CSharpCode' }, readText), { name: 'a.cs', content: 'return 1;', lane: 'CSharpCode' });
  assert.deepEqual(await candidateSource({ name: 'a.cs', content: 'inline' }), { name: 'a.cs', content: 'inline' });
  await assert.rejects(candidateSource({ name: 'a.cs', content: 'inline', path: 'draft.cs' }, readText), /either content or path/);
  await assert.rejects(candidateSource({ name: 'a.cs', path: 'draft.cs' }), /workspace is unavailable/);
  await assert.rejects(candidateSource({ name: 'a.cs' }, readText), /content or path/);
});
