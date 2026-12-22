// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxProvider, fauxAssistantMessage, type FauxResponseStep } from '@earendil-works/pi-ai/providers/faux';
import type { Context, ImageContent } from '@earendil-works/pi-ai';
import type { WorkerModelPolicy } from '@aimo/agent-orchestrator';
import type { Artifact, ArtifactRef } from '@aimo/contracts';
import type { Artifacts } from '../src/artifacts.js';
import type { Actor } from '../src/auth.js';
import { createCodexDecisionPort, type DecisionRuntime } from '../src/decisions/codex.js';
import { decisionRequest, parseDecisionsConfiguration, resolveDecisions } from '../src/decisions/jev.js';
import { attachDecisionPreviews, DECISION_PREVIEW_BYTE_LIMIT, loadDecisionPreviews } from '../src/decisions/previews.js';
import { consultGate, DEFAULT_GATE_SETTINGS, type DecisionGateName } from '../src/subagents/decision-gates.js';
import { DesignResourceGraph } from '../src/design-workflows/resource-graph.js';
import { digest, Store } from '../src/store.js';

const gates = [
  { gate: 'worker_stop', choices: ['resume', 'retry_fresh', 'report_to_parent'], fallback: 'report_to_parent', state: { stopReason: 'provider_error', turns: 3 } },
  { gate: 'routing', choices: ['fast', 'strong'], fallback: 'strong', state: { kind: 'analysis', estimatedTokens: 500, largeContext: false, hostWrites: false } },
  { gate: 'link_purpose', choices: ['reference', 'constraint', 'input_data', 'iterated_from', 'compare', 'unspecified'], fallback: 'unspecified', state: { source: { kind: 'artifact', title: 'Reference' }, target: { kind: 'workflow', title: 'Massing' }, existingLinks: [] } },
  { gate: 'scope_review', choices: ['approve', 'ask_person'], fallback: 'ask_person', state: { latestRequest: 'Edit the pavilion.',
    changes: [{ displayName: 'Pavilion', targetKind: 'Rhino', documentKind: 'RhinoDocument', role: 'editable', op: 'add', observed: true, created: false }], currentScope: [] } },
] as const;
const policy: WorkerModelPolicy = { revision: 'test', allowed: [{ provider: 'openai-codex', id: 'fast' }, { provider: 'openai-codex', id: 'strong' }],
  presets: { quick: { model: { provider: 'openai-codex', id: 'fast' } } }, tiers: { fast: 'quick' }, serviceFastModel: { provider: 'openai-codex', id: 'strong' } };
const image: ImageContent = { type: 'image', mimeType: 'image/png', data: Buffer.from('preview').toString('base64') };

function fixture(responses: FauxResponseStep[], vision = true) {
  const faux = fauxProvider({ provider: 'openai-codex', models: [{ id: 'fast', input: vision ? ['text', 'image'] : ['text'] }, { id: 'strong' }] });
  const models = createModels(); models.setProvider(faux.provider); faux.setResponses(responses);
  const requests: { model: string; context: Context; signal?: AbortSignal; maxTokens?: number; reasoning?: string }[] = [];
  const runtime: DecisionRuntime = {
    getModel: models.getModel.bind(models), hasConfiguredAuth: () => true,
    completeSimple: async (model, context, options) => {
      requests.push({ model: model.id, context, signal: options?.signal, maxTokens: options?.maxTokens, reasoning: options?.reasoning });
      return models.completeSimple(model, context, options);
    },
  };
  return { faux, runtime, requests, options: { runtime: async () => runtime, policy } };
}

for (const value of gates) {
  test(`${value.gate}: faux fast-tier answer uses existing criteria and minimized text`, async () => {
    const f = fixture([fauxAssistantMessage(JSON.stringify({ option: value.choices[0], confidence: 0.95 }))]);
    const configuration = parseDecisionsConfiguration({});
    const state = { ...value.state, path: '/private/original', handle: 'secret-handle', prompt: 'unbounded',
      ...(value.gate === 'link_purpose' ? { source: { ...value.state.source, path: '/private/source', handle: 'hidden' } } : {}) };
    const answer = await consultGate(createCodexDecisionPort(configuration, f.options), value.gate, state, value.choices, value.fallback);
    assert.equal(answer.option, value.choices[0]); assert.equal(answer.fallback, false); assert.equal(answer.confidence, 0.95);
    assert.ok(answer.latencyMs >= 0);
    const request = f.requests[0]!;
    assert.equal(request.model, 'fast'); assert.equal(request.maxTokens, 400); assert.equal(request.reasoning, 'low');
    assert.ok(request.signal); assert.ok(!JSON.stringify(request.context).includes('/private'));
    assert.ok(!JSON.stringify(request.context).includes('hidden')); assert.ok(!JSON.stringify(request.context).includes('secret-handle'));
    const criteria = decisionRequest(configuration, value.gate, {}, value.choices).questions as Record<string, { instructions: string; criteria: Record<string, string> }>;
    assert.ok(request.context.systemPrompt?.includes(criteria[value.gate]!.instructions));
    for (const description of Object.values(criteria[value.gate]!.criteria)) assert.ok(request.context.systemPrompt?.includes(description));
  });

  test(`${value.gate}: malformed, unlisted and low-confidence faux answers retain its exact fallback`, async () => {
    const cases = [
      ['not json', 'invalid_option'], ['[]', 'invalid_option'], ['null', 'invalid_option'], ['{}', 'invalid_option'],
      [JSON.stringify({ option: 'not_listed', confidence: 0.99 }), 'invalid_option'],
      [JSON.stringify({ option: value.choices[0], confidence: 0.1 }), 'low_confidence'],
      [JSON.stringify({ option: value.choices[0], confidence: '0.99' }), 'low_confidence'],
      [JSON.stringify({ option: value.choices[0], confidence: 1.01 }), 'low_confidence'],
    ];
    for (const [text, reason] of cases) {
      const f = fixture([fauxAssistantMessage(text!)]);
      const port = createCodexDecisionPort(parseDecisionsConfiguration({}), f.options);
      const outcome = await consultGate(port, value.gate, value.state, value.choices, value.fallback);
      assert.deepEqual([outcome.option, outcome.fallback, outcome.reason], [value.fallback, true, reason]);
      assert.equal((await port(value.gate, value.state, [])).reason, 'invalid_option');
    }
  });

  test(`${value.gate}: disabled, missing model/auth and provider errors fall back without throwing`, async () => {
    const f = fixture([fauxAssistantMessage('failure', { stopReason: 'error', errorMessage: 'faux error' })]);
    const configuration = parseDecisionsConfiguration({});
    const absent: DecisionRuntime = { ...f.runtime, getModel: () => undefined };
    const unauthenticated: DecisionRuntime = { ...f.runtime, hasConfiguredAuth: () => false };
    const entries = [
      { config: parseDecisionsConfiguration({ gates: { [value.gate]: { enabled: false } } }), options: f.options, reason: 'gate_unavailable' },
      { config: configuration, options: { ...f.options, policy: { revision: 'none', allowed: [] } }, reason: 'gate_unavailable' },
      { config: configuration, options: { ...f.options, runtime: async () => absent }, reason: 'gate_unavailable' },
      { config: configuration, options: { ...f.options, runtime: async () => unauthenticated }, reason: 'gate_unavailable' },
      { config: configuration, options: { ...f.options, runtime: async () => { throw new Error('runtime unavailable'); } }, reason: 'gate_failed' },
      { config: configuration, options: f.options, reason: 'gate_failed' },
    ];
    for (const entry of entries) {
      const outcome = await consultGate(createCodexDecisionPort(entry.config, entry.options), value.gate, value.state, value.choices, value.fallback);
      assert.deepEqual([outcome.option, outcome.fallback, outcome.reason], [value.fallback, true, entry.reason]);
    }
    assert.equal(f.faux.state.callCount, 1);
  });

  test(`${value.gate}: per-gate timeout aborts faux transport and discards late answers`, async () => {
    let signal: AbortSignal | undefined;
    const f = fixture([async (_context, options) => {
      signal = options?.signal;
      await new Promise(resolve => setTimeout(resolve, 100));
      return fauxAssistantMessage(JSON.stringify({ option: value.choices[0], confidence: 0.99 }));
    }]);
    const port = createCodexDecisionPort(parseDecisionsConfiguration({ timeoutMs: 500, gates: { [value.gate]: { enabled: true, timeoutMs: 50 } } }), f.options);
    assert.equal(port.settings?.(value.gate).timeoutMs, 50);
    const started = Date.now(), answer = await port(value.gate, value.state, value.choices);
    assert.equal(answer.reason, 'timeout'); assert.equal(answer.option, null); assert.equal(answer.fallback, true);
    assert.ok(Date.now() - started < 300); assert.equal(signal?.aborted, true);
    await new Promise(resolve => setTimeout(resolve, 110)); assert.equal(answer.option, null);
  });
}

test('Codex bounds lazy runtime loading within the gate deadline', async () => {
  const f = fixture([]);
  let release!: (runtime: DecisionRuntime) => void;
  const loaded = new Promise<DecisionRuntime>(resolve => { release = resolve; });
  const port = createCodexDecisionPort(parseDecisionsConfiguration({ timeoutMs: 50 }), { ...f.options, runtime: () => loaded });
  const keepAlive = setTimeout(() => {}, 1000);
  try {
    assert.equal((await port('routing', {}, ['fast', 'strong'])).reason, 'timeout');
    release(f.runtime); await new Promise(resolve => setImmediate(resolve)); assert.equal(f.faux.state.callCount, 0);
  } finally { clearTimeout(keepAlive); }
});

test('only link_purpose gets at most two bounded preview images; Jev and audit state stay text-only', async () => {
  for (const value of gates) {
    const f = fixture([fauxAssistantMessage(JSON.stringify({ option: value.choices[0], confidence: 1 }))]);
    const state = { ...value.state }, before = digest(state);
    attachDecisionPreviews(state, [image, image, image]);
    await createCodexDecisionPort(parseDecisionsConfiguration({}), f.options)(value.gate, state, value.choices);
    const content = f.requests[0]!.context.messages[0]!.content;
    assert.ok(Array.isArray(content));
    assert.equal(content.filter(part => part.type === 'image').length, value.gate === 'link_purpose' ? 2 : 0);
    assert.equal(digest(state), before);
    assert.ok(!JSON.stringify(decisionRequest(parseDecisionsConfiguration({ provider: 'jev' }), value.gate, state, value.choices)).includes(image.data));
  }
  for (const previews of [[], [{ ...image, mimeType: 'image/svg+xml' }], [{ ...image, data: Buffer.alloc(DECISION_PREVIEW_BYTE_LIMIT + 1).toString('base64') }]]) {
    const f = fixture([fauxAssistantMessage('{"option":"reference","confidence":1}')]);
    const state = { ...gates[2].state }; attachDecisionPreviews(state, previews);
    assert.equal((await createCodexDecisionPort(parseDecisionsConfiguration({}), f.options)('link_purpose', state, gates[2].choices)).fallback, false);
    assert.ok(!JSON.stringify(f.requests[0]!.context).includes('"type":"image"'));
  }
  const textOnly = fixture([fauxAssistantMessage('{"option":"reference","confidence":1}')], false);
  const state = { ...gates[2].state }; attachDecisionPreviews(state, [image]);
  await createCodexDecisionPort(parseDecisionsConfiguration({}), textOnly.options)('link_purpose', state, gates[2].choices);
  assert.ok(!JSON.stringify(textOnly.requests[0]!.context).includes('"type":"image"'));
});

test('provider selection defaults to Codex, allows explicit Jev, rejects unknown configuration, and preserves settings', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-decision-config-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'decisions.json'), environment = { AIMO_DECISIONS_CONFIG: path, AIMO_PI_CONFIG_DIR: directory };
  const f = fixture([fauxAssistantMessage('{"option":"fast","confidence":1}')]);
  const rejectedFetch = (async () => { throw new Error('Codex must not use fetch'); }) as typeof fetch;
  const ready = resolveDecisions(environment, rejectedFetch, f.options);
  assert.equal(ready.status, 'ready'); assert.equal(ready.configuration?.provider, 'codex');
  assert.equal(ready.configuration?.timeoutMs, 4000); assert.equal(DEFAULT_GATE_SETTINGS.timeoutMs, 4000);
  assert.equal((await ready.port!('routing', {}, ['fast', 'strong'])).option, 'fast');
  assert.equal(resolveDecisions(environment).reason, 'decisions_model_unavailable');
  writeFileSync(path, JSON.stringify({ provider: 'jev' }));
  assert.equal(resolveDecisions(environment, rejectedFetch, f.options).reason, 'decisions_credential_missing');
  writeFileSync(join(directory, 'auth.json'), JSON.stringify({ openrouter: { key: 'fixture-key' } }));
  const jev = resolveDecisions(environment, (async () => new Response(JSON.stringify({ answers: { routing: { type: 'choice', choice: 'fast', confidence: 0.99 } } }))) as typeof fetch, f.options);
  assert.equal(jev.status, 'ready'); assert.equal(jev.configuration?.provider, 'jev');
  assert.equal((await jev.port!('routing', {}, ['fast', 'strong'])).option, 'fast');
  assert.equal(f.faux.state.callCount, 1);
  for (const provider of ['openrouter', 'unknown', '', null, 1]) {
    writeFileSync(path, JSON.stringify({ provider }));
    const disabled = resolveDecisions(environment, rejectedFetch, f.options);
    assert.equal(disabled.status, 'disabled'); assert.equal(disabled.reason, 'decisions_config_invalid:provider'); assert.equal(disabled.port, undefined);
  }
  writeFileSync(path, JSON.stringify({ gates: Object.fromEntries(gates.map(value => [value.gate, { enabled: false }])) }));
  assert.equal(resolveDecisions(environment, rejectedFetch, f.options).reason, 'decisions_gates_disabled');
  assert.throws(() => parseDecisionsConfiguration({ unexpected: true }), /decisions_config_invalid:unexpected/);
  const configuration = parseDecisionsConfiguration({ threshold: 0.8, timeoutMs: 3000, gates: { routing: { enabled: true, timeoutMs: 100, threshold: 0.9 } } });
  const port = createCodexDecisionPort(configuration, f.options);
  assert.deepEqual(port.settings?.('routing'), { threshold: 0.9, timeoutMs: 100 });
  assert.deepEqual(port.settings?.('worker_stop'), { threshold: 0.8, timeoutMs: 3000 });
});

test('bounded property: shared confidence acceptance agrees with Codex faux answers', async () => {
  await fc.assert(fc.asyncProperty(fc.constantFrom(...gates), fc.double({ min: -1, max: 2, noNaN: true, noDefaultInfinity: true }), fc.boolean(),
    async (value, confidence, listed) => {
      const option = listed ? value.choices[0] : 'unlisted';
      const f = fixture([fauxAssistantMessage(JSON.stringify({ option, confidence }))]);
      const outcome = await consultGate(createCodexDecisionPort(parseDecisionsConfiguration({}), f.options), value.gate, value.state, value.choices, value.fallback);
      const accepted = listed && confidence >= 0.85 && confidence <= 1;
      assert.equal(outcome.fallback, !accepted); assert.equal(outcome.option, accepted ? option : value.fallback);
    }), { seed: 20261007, numRuns: 100 });
});

test('link call site reads existing authorized previews once, never originals, and tolerates missing or invalid previews', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-decision-previews-')), store = new Store(directory, true);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const actor: Actor = { kind: 'user', principalId: 'owner', sessionId: 'session', csrfToken: 'csrf' };
  const refs = ['source', 'target', 'source-preview', 'target-preview'].map(artifactId => ({ artifactId, version: 1 }));
  const metadata = new Map<string, Artifact>(refs.map(ref => [ref.artifactId, { ...ref, projectId: 'project', kind: 'image', name: 'preview.png', mediaType: 'image/png',
    size: 7, availability: 'available', previewRefs: [], parentRefs: [], origin: 'generated', contentHash: 'sha256:fixture', createdAt: new Date().toISOString() }]));
  metadata.get('source')!.previewRefs = [refs[2]!]; metadata.get('target')!.previewRefs = [refs[3]!];
  const reads: string[] = [], artifacts = {
    list: () => [...metadata.values()],
    authorize: (_actor: Actor, ref: ArtifactRef) => { const artifact = metadata.get(ref.artifactId); if (!artifact) throw new Error('missing'); return artifact; },
    path: (ref: ArtifactRef) => { reads.push(ref.artifactId); return join(directory, ref.artifactId); },
  } as unknown as Artifacts;
  writeFileSync(join(directory, 'source-preview'), 'preview'); writeFileSync(join(directory, 'target-preview'), 'preview');
  const f = fixture([fauxAssistantMessage('{"option":"reference","confidence":1}')]);
  const graph = new DesignResourceGraph(store, () => {}, artifacts, undefined, createCodexDecisionPort(parseDecisionsConfiguration({}), f.options));
  graph.create(actor, 'project', 'artifact', 'Source', 'source-card', refs[0]); graph.create(actor, 'project', 'artifact', 'Target', 'target-card', refs[1]);
  const input = { sourceResourceId: 'source-card', targetResourceId: 'target-card', relationId: 'link' };
  assert.equal((await graph.suggestPurpose(actor, 'project', input)).suggestion?.purpose, 'reference');
  await graph.suggestPurpose(actor, 'project', input);
  assert.deepEqual(reads, ['source-preview', 'target-preview']); assert.equal(f.faux.state.callCount, 1);
  assert.ok(!JSON.stringify(store.all('decision_gate_call')).includes(image.data));
  assert.ok(!JSON.stringify(store.all('design_relation_suggestion')).includes(image.data));
  metadata.get('source-preview')!.projectId = 'foreign'; metadata.get('target-preview')!.size = DECISION_PREVIEW_BYTE_LIMIT + 1;
  assert.deepEqual(await loadDecisionPreviews(artifacts, actor, 'project', refs.slice(0, 2)), []);
  metadata.get('target-preview')!.size = 7;
  const targetOnly = await loadDecisionPreviews(artifacts, actor, 'project', refs.slice(0, 2));
  assert.equal(targetOnly.length, 1); assert.equal(targetOnly[0]!.card, 'target');
  const state = { ...gates[2].state }; attachDecisionPreviews(state, targetOnly);
  f.faux.setResponses([fauxAssistantMessage('{"option":"reference","confidence":1}')]);
  await createCodexDecisionPort(parseDecisionsConfiguration({}), f.options)('link_purpose', state, gates[2].choices);
  assert.ok(JSON.stringify(f.requests.at(-1)!.context).includes('Preview of the target card:'));
  assert.ok(!JSON.stringify(f.requests.at(-1)!.context).includes('Preview of the source card:'));
  metadata.get('source-preview')!.projectId = 'project'; metadata.get('source-preview')!.mediaType = 'image/svg+xml';
  metadata.get('target')!.previewRefs = [];
  assert.deepEqual(await loadDecisionPreviews(artifacts, actor, 'project', refs.slice(0, 2)), []);
  metadata.get('source-preview')!.mediaType = 'image/png'; rmSync(join(directory, 'source-preview'));
  assert.deepEqual(await loadDecisionPreviews(artifacts, actor, 'project', refs.slice(0, 2)), []);
  assert.deepEqual(await loadDecisionPreviews(undefined, actor, 'project', refs), []);
});
