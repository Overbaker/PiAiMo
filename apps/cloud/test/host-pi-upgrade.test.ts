// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { InMemoryCredentialStore, type TranscriptContext } from '@earendil-works/pi-ai';
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '../../../packages/durable-host/test/pi-support.js';
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent';
import type { ExtensionFactory, TurnEndEvent } from '@earendil-works/pi-coding-agent';
import { Type } from '@aimo/host-api';
import { loadLocalPiRuntime } from '../src/pi-config.js';

async function fixture(factory?: ExtensionFactory) {
  const directory = mkdtempSync(join(import.meta.dirname, '.pi-upgrade-'));
  const faux = fauxProvider({ provider: 'upgrade-faux' });
  const runtime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null, refreshOnCreate: false, allowModelNetwork: false });
  runtime.registerNativeProvider(faux.provider);
  const settings = SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } });
  const manager = SessionManager.inMemory(directory);
  const loader = new DefaultResourceLoader({
    cwd: directory, agentDir: directory, settingsManager: settings,
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    ...(factory ? { extensionFactories: [{ name: 'upgrade-boundaries', hidden: true, factory }] } : {}),
    systemPromptOverride: () => 'Offline upgrade acceptance.',
  });
  await loader.reload();
  const { session } = await createAgentSession({ cwd: directory, agentDir: directory, resourceLoader: loader,
    settingsManager: settings, sessionManager: manager, modelRuntime: runtime, model: faux.getModel(), noTools: 'builtin',
    customTools: [{ name: 'echo', label: 'Echo', description: 'Echo a value.', parameters: Type.Object({ value: Type.String() }),
      execute: async (_id, args) => ({ content: [{ type: 'text', text: args.value }], details: {} }) }],
  });
  return { session, manager, faux, close: () => { session.dispose(); rmSync(directory, { recursive: true, force: true }); } };
}

test('Pi 1.5.0 reuses the stored openai-codex OAuth identity without login or provider calls', async t => {
  const directory = mkdtempSync(join(import.meta.dirname, '.pi-upgrade-oauth-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  t.mock.method(globalThis, 'fetch', () => { throw new Error('OAuth acceptance must remain offline'); });
  const auth = { 'openai-codex': { type: 'oauth', access: 'faux-existing-access', refresh: 'faux-existing-refresh',
    expires: Date.now() + 24 * 60 * 60_000, accountId: 'faux-existing-account' } };
  writeFileSync(join(directory, 'auth.json'), JSON.stringify(auth));
  writeFileSync(join(directory, 'settings.json'), JSON.stringify({ defaultProvider: 'openai-codex', defaultModel: 'gpt-6-astra', defaultThinkingLevel: 'high' }));
  const before = readFileSync(join(directory, 'auth.json'), 'utf8');
  const configured = await loadLocalPiRuntime(directory, join(directory, '..', '.pi-upgrade-cache-' + directory.split('/').at(-1)));
  t.after(() => rmSync(configured.metadata.cacheDirectory as string, { recursive: true, force: true }));
  assert.equal(configured.provider, 'openai-codex');
  assert.equal(configured.runtime.getProvider('openai-codex')?.name, 'OpenAI Codex (legacy)');
  assert.equal(configured.runtime.getModel('openai-codex', 'gpt-6-astra')?.api, 'openai-codex-responses');
  assert.equal(configured.runtime.isUsingOAuth('openai-codex'), true);
  assert.equal((await configured.runtime.getAuth('openai-codex'))?.auth.apiKey, auth['openai-codex'].access);
  assert.equal(readFileSync(join(directory, 'auth.json'), 'utf8'), before);
  const oauth = configured.runtime.getProvider('openai-codex')!.auth.oauth!;
  let refreshes = 0;
  t.mock.method(oauth, 'login', () => { assert.fail('An existing Codex credential must not require login'); });
  t.mock.method(oauth, 'refresh', async credential => {
    refreshes++;
    assert.equal(credential.accountId, auth['openai-codex'].accountId);
    return { ...credential, access: 'faux-refreshed-access', refresh: 'faux-refreshed-refresh', expires: Date.now() + 24 * 60 * 60_000 };
  });
  writeFileSync(join(directory, 'auth.json'), JSON.stringify({ 'openai-codex': { ...auth['openai-codex'], expires: 0 } }));
  assert.equal((await configured.runtime.getAuth('openai-codex'))?.auth.apiKey, 'faux-refreshed-access');
  assert.equal(refreshes, 1);
  const refreshed = JSON.parse(readFileSync(join(directory, 'auth.json'), 'utf8'));
  assert.deepEqual(Object.keys(refreshed), ['openai-codex']);
  assert.equal(refreshed['openai-codex'].accountId, auth['openai-codex'].accountId);
});

test('provider context follows SessionManager appends and ignores unpersisted agent message replacement', async () => {
  const f = await fixture();
  try {
    const contexts: TranscriptContext[] = [];
    f.faux.setResponses([context => { contexts.push(context); return fauxAssistantMessage('first'); },
      context => { contexts.push(context); return fauxAssistantMessage('second'); }]);
    await f.session.prompt('Persisted first input.');
    f.manager.appendCustomMessageEntry('aimo.fixture', 'Persisted between runs.', false);
    f.session.refreshContext();
    f.session.agent.state.messages = [{ role: 'user', content: 'Unpersisted replacement.', timestamp: Date.now() }];
    await f.session.prompt('Persisted second input.');
    assert.match(JSON.stringify(contexts[1]), /Persisted first input/);
    assert.match(JSON.stringify(contexts[1]), /Persisted between runs/);
    assert.doesNotMatch(JSON.stringify(contexts[1]), /Unpersisted replacement/);
    assert.equal(f.faux.state.callCount, 2);
  } finally { f.close(); }
});

test('turn_end boundaries expose persisted entry identities and continue once with an ordered custom entry', async () => {
  const boundaries: TurnEndEvent[] = [];
  const f = await fixture(api => {
    api.on('turn_end', event => {
      boundaries.push(event);
      if (boundaries.length === 2) return { entries: [...event.entries, { type: 'custom_message', customType: 'aimo.boundary', content: 'Boundary input.', display: false }], continue: true };
    });
  });
  try {
    let finalContext: TranscriptContext | undefined;
    f.faux.setResponses([fauxAssistantMessage(fauxToolCall('echo', { value: 'echoed' }), { stopReason: 'toolUse' }),
      fauxAssistantMessage(fauxText('Initial answer.')), context => { finalContext = context; return fauxAssistantMessage('Extended answer.'); }]);
    await f.session.prompt('Exercise one tool and the final boundary.');
    assert.equal(f.faux.state.callCount, 3);
    assert.equal(boundaries.length, 3);
    assert.ok(boundaries.every(event => f.manager.getEntry(event.messageEntryId)?.type === 'message'));
    assert.equal(boundaries[0]!.toolResultEntryIds.length, 1);
    assert.equal(f.manager.getEntry(boundaries[0]!.toolResultEntryIds[0]!)?.type, 'message');
    assert.match(JSON.stringify(finalContext), /Boundary input/);
    assert.equal(f.manager.getBranch().filter(entry => entry.type === 'custom_message' && entry.customType === 'aimo.boundary').length, 1);
  } finally { f.close(); }
});

for (const stopReason of ['error', 'aborted'] as const) {
  test(`finishTurn observes ${stopReason} while the provider hard exit prevents forced continuation`, async () => {
    const f = await fixture();
    try {
      const seen: string[] = [];
      const previous = f.session.agent.finishTurn;
      f.session.agent.finishTurn = async (turn, signal) => { await previous?.(turn, signal); seen.push(turn.message.stopReason); return { action: 'continue' }; };
      f.faux.setResponses([fauxAssistantMessage([], { stopReason, errorMessage: 'Faux hard exit.' }), fauxAssistantMessage('Must remain queued.')]);
      await f.session.prompt('Exercise hard exit.');
      await f.session.waitForIdle();
      assert.deepEqual(seen, [stopReason]);
      assert.equal(f.faux.state.callCount, 1);
      assert.equal(f.faux.getPendingResponseCount(), 1);
    } finally { f.close(); }
  });
}

test('agent_settled requested runs start after all settled handlers observe idle state', async () => {
  const order: string[] = [];
  let started = 0, queued = false;
  const f = await fixture(api => {
    api.on('agent_start', () => { order.push('start:' + ++started); });
    api.on('agent_settled', async (_event, context) => {
      order.push('first:' + started);
      assert.equal(context.isIdle(), true);
      if (!queued) { queued = true; api.sendUserMessage('Deferred second run.'); }
    });
    api.on('agent_settled', (_event, context) => { assert.equal(context.isIdle(), true); order.push('second:' + started); });
  });
  try {
    f.faux.setResponses([fauxAssistantMessage('First run.'), fauxAssistantMessage('Second run.')]);
    await f.session.prompt('First input.');
    await f.session.waitForIdle();
    assert.deepEqual(order, ['start:1', 'first:1', 'second:1', 'start:2', 'first:2', 'second:2']);
    assert.equal(f.faux.state.callCount, 2);
  } finally { f.close(); }
});
