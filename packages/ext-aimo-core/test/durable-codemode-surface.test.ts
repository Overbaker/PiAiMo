// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { it } from 'node:test';
import fc from 'fast-check';
import { Type } from '@aimo/host-api';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { createRegistry, defineExtension, Harness, MemoryStorage } from '@earendil-works/pi-durable';
import { createCodemodeTool } from '../src/codemode/index.js';
import { BACKGROUND_CONTEXT, fixture, textContent } from './durable-codemode-helpers.js';

it('P35: declarations are bounded, direct registrations remain intact, and the inner set is exact', async () => {
  const f = await fixture();
  const before = [...f.registrations];
  const tool = createCodemodeTool(f.host, f.tools);
  assert.equal(tool.replay, 'safe');
  assert.ok(Math.ceil(tool.description.length / 4) <= 3000);
  assert.deepEqual(f.registrations, before);
  assert.match(tool.description, /"reconcile"/);
  assert.doesNotMatch(tool.description, /"cancel"/);
  const result = await f.run('text(ALL_TOOLS.map(t => t.name));');
  assert.equal(result.isError, false);
  assert.deepEqual(JSON.parse(result.output![0]!.type === 'text' ? result.output![0]!.text : ''), before.map(tool => tool.name));
  assert.throws(() => createCodemodeTool(f.host, { ...f.tools, registrations: before.slice(1) }), /exactly one read/);
  assert.throws(() => createCodemodeTool(f.host, { ...f.tools, registrations: [...before, before[0]!] }), /exactly one read/);
  assert.throws(() => createCodemodeTool(f.host, { ...f.tools, registrations: before.map(item => ({ ...item, description: 'x'.repeat(13000) })) }), /3000/);
});

it('P35: forbidden names and computed aliases never reach tools', async () => {
  await fc.assert(fc.asyncProperty(fc.constantFrom('aimo_ask', 'aimo_complete', 'aimo_scope', 'aimo_reload_host', 'codemode', 'constructor', '__proto__', 'read_alias'), async name => {
    const f = await fixture();
    const result = await f.run(`await tools[${JSON.stringify(name)}]({});`);
    assert.equal(result.isError, true);
    assert.equal(f.runs.length, 0);
    await f.session.close(BACKGROUND_CONTEXT);
  }), { seed: 3501, numRuns: 16 });
});

it('P35: prepares then validates, captures output/details/diagnostics, and restricts execution actions', async () => {
  const f = await fixture();
  f.registrations[0]!.prepareArguments = args => ({ path: (args as { filename: string }).filename });
  const result = await f.run(`text(await tools.read({filename:'a'}));
    try { await tools.write({bogus: true}); } catch(e) { text(e.message); }
    try { await tools.aimo_execution({action:'cancel',executionIds:['e']}); } catch(e) { text(e.message); }
    text(await tools.aimo_execution({action:'status',executionIds:['e']}));
    text(await tools.aimo_execution({action:'wait',executionIds:['e']}));
    text(await tools.aimo_execution({action:'reconcile',executionIds:['e']}));`);
  assert.equal(result.isError, false);
  assert.match(textContent(result), /captured:a/);
  assert.match(textContent(result), /Validation failed/);
  assert.equal(f.runs.length, 4);
  const call = await f.journal();
  assert.deepEqual(call.attempts.map(attempt => attempt.state), ['ok', 'error', 'error', 'ok', 'ok', 'ok']);
  assert.deepEqual(call.attempts[0]!.details, { path: 'a' });
  assert.deepEqual(call.attempts[0]!.diagnostics, [{ severity: 'info', message: 'captured diagnostic' }]);
  assert.deepEqual(f.outerOutputs, []);
  assert.equal(f.runs[0]!.api.outputWindow, undefined);
  assert.equal(f.runs[0]!.api.callId, 'outer#1');
  assert.notEqual(f.runs[0]!.api.env, f.api.env);
});

it('P35: parallel reads run through a real Durable Harness using only the faux provider', { timeout: 15000 }, async () => {
  const f = await fixture();
  const direct = [...f.registrations, ...['aimo_ask', 'aimo_scope', 'aimo_complete', 'aimo_reload_host'].map(name => ({
    name, description: name, parameters: Type.Object({}), execute: async () => ({}),
  }))];
  f.tools.registrations = direct;
  const codemode = createCodemodeTool(f.host, f.tools);
  const extension = defineExtension({ name: 'test-core', tools: [...direct, codemode] });
  const registry = createRegistry();
  registry.install(extension);
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall('codemode', { code: 'text(await Promise.all(["a","b","c"].map(path => tools.read({path}))));' }), { stopReason: 'toolUse' }),
    fauxAssistantMessage('done'),
  ]);
  const harness = await Harness.open(new MemoryStorage(), { models, registry }, BACKGROUND_CONTEXT);
  try {
    const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: faux.getModel().provider, modelId: faux.getModel().id } } });
    assert.deepEqual((await root.agent(BACKGROUND_CONTEXT)).tools.map(tool => tool.name), [...direct.map(tool => tool.name), 'codemode']);
    const submission = await root.submit({ type: 'input', content: 'read three files' }, BACKGROUND_CONTEXT);
    assert.equal((await submission.wait(BACKGROUND_CONTEXT)).status, 'done');
    assert.equal(f.runs.length, 3);
    assert.equal(faux.state.callCount, 2);
  } finally {
    await harness.close(BACKGROUND_CONTEXT);
  }
});
