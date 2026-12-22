// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { WorkerModelPolicy } from '@aimo/agent-orchestrator';
import type { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { DEFAULT_EXPERIENCE_GATE_SETTINGS, MAX_ENTRIES, boundCaptureContext, captureGatePrompt, captureInputDigest, consultExperienceGate, containsSecret, createPiExperienceGatePort, experienceGateSettingsFromEnv, parseCaptureAnswer, redactSecrets, type CaptureContext, type ExperienceGatePort } from '../src/experience/gate.js';
import { GATE_REASONING } from '../src/decisions/generation-options.js';

/** aimo-automatic-experience-libraries D1 (2026-09-28): the experience_capture gate distils bounded run facts; its fallback is "capture nothing". */
const context = (over: Partial<CaptureContext> = {}): CaptureContext => ({ runId: 'run-1', projectId: 'p1', intent: '为南向办公立面设计一套参数化遮阳百叶', summary: '已交付两种密度方案。', outcome: 'succeeded', executions: [{ executionId: 'exec-1', outcome: 'succeeded', artifacts: 2 }], artifacts: ['louvers.gh'], host: { targetKind: 'host_selector', scope: 'GhDocument' }, workers: ['密度方案对比'], ...over });
const entry = (over: Record<string, unknown> = {}) => ({ key: 'facade-louver-spacing', kind: 'parameter', title: '百叶间距', summary: '间距 450–600 mm 均满足日照遮挡。', facts: ['600 mm 更省材料'], general: false, confidence: 0.9, ...over });
const answer = (value: unknown): ExperienceGatePort => async () => ({ text: typeof value === 'string' ? value : JSON.stringify(value), model: 'test/fast' });

test('parsing: the JSON object is read from prose or a fence; keys, kinds, lengths and confidence are enforced; at most six entries', () => {
  const parsed = parseCaptureAnswer('Here you go:\n```json\n' + JSON.stringify({ entries: [entry(), entry({ key: 'Second-Key', kind: 'worked', title: 'T'.repeat(500), summary: 'S', facts: Array.from({ length: 20 }, (_, i) => 'f' + i), confidence: 0.7 })], reason: 'two things' }) + '\n```')!;
  assert.equal(parsed.entries.length, 2); assert.equal(parsed.reason, 'two things');
  assert.equal(parsed.entries[1]!.key, 'second-key', 'keys are lower-cased'); assert.equal(parsed.entries[1]!.title.length, 160); assert.equal(parsed.entries[1]!.facts.length, 12);
  assert.equal(parseCaptureAnswer('no json'), undefined); assert.equal(parseCaptureAnswer('{"reason":"x"}'), undefined, 'entries must be an array');
  const invalid = parseCaptureAnswer(JSON.stringify({ entries: [entry({ key: 'ab' }), entry({ kind: 'opinion' }), entry({ confidence: 1.5 }), entry({ confidence: 0.3 }), entry({ title: '' }), 'junk', entry({ key: 'dup' }), entry({ key: 'dup' })] }))!;
  assert.equal(invalid.entries.length, 1, 'only the first "dup" survives'); assert.equal(invalid.rejectedInvalid, 7);
  const many = parseCaptureAnswer(JSON.stringify({ entries: Array.from({ length: 10 }, (_, i) => entry({ key: 'key-' + i })) }))!;
  assert.equal(many.entries.length, MAX_ENTRIES); assert.equal(many.rejectedInvalid, 4);
  const empty = parseCaptureAnswer('{"entries":[]}')!; assert.deepEqual(empty.entries, []); assert.equal(empty.reason, 'nothing to keep');
});

test('secrets: entries carrying credential patterns are rejected and counted; run facts are redacted before they leave', () => {
  for (const text of ['Bearer abcdefghijklmnop', 'api_key = sk-abcdefgh12345678', 'password: hunter22', 'token=ghp_ABCDEFGHIJKLMNOP', 'AKIAABCDEFGHIJKLMNOP']) assert.equal(containsSecret(text), true, text);
  for (const text of ['间距 450–600 mm', 'The token count was 12', 'passwords are stored elsewhere']) assert.equal(containsSecret(text), false, text);
  const parsed = parseCaptureAnswer(JSON.stringify({ entries: [entry(), entry({ key: 'leak', facts: ['use Bearer abcdefghijklmnop'] }), entry({ key: 'leak-2', detail: 'api-key: sk-abcdefgh12345678' })] }))!;
  assert.equal(parsed.entries.length, 1); assert.equal(parsed.rejectedSecrets, 2);
  assert.equal(redactSecrets('call with Bearer abcdefghijklmnop now'), 'call with [redacted] now');
  const bounded = boundCaptureContext(context({ intent: 'I'.repeat(5000) + ' password: hunter22', executions: Array.from({ length: 40 }, (_, i) => ({ executionId: 'e' + i, outcome: 'succeeded', artifacts: 1 })), workers: Array.from({ length: 20 }, () => 'w') }));
  assert.equal(bounded.intent.length, 2000); assert.doesNotMatch(bounded.intent, /hunter22/); assert.equal(bounded.executions.length, 16); assert.equal(bounded.workers.length, 8);
});

test('prompt shape and digest: the JSON contract in the system text, the bounded facts in the user turn; same facts, same digest', () => {
  const prompt = captureGatePrompt(context());
  assert.match(prompt.system, /"kind":"asked"\|"worked"\|"failed"\|"parameter"\|"method"\|"host_fact"/); assert.match(prompt.system, /Never invent verification/); assert.match(prompt.system, /Never include credentials/);
  assert.match(prompt.user, /^Intent: 为南向办公立面/); assert.match(prompt.user, /Outcome: succeeded/); assert.match(prompt.user, /Host executions: exec-1 succeeded \(2 artifacts\)/); assert.match(prompt.user, /Host target: host_selector \/ GhDocument/); assert.match(prompt.user, /Worker packages: 密度方案对比/);
  assert.equal(captureInputDigest(context()), captureInputDigest(context())); assert.notEqual(captureInputDigest(context()), captureInputDigest(context({ intent: 'other' })));
});

test('consulting: valid answers capture; missing port, unavailable, thrown, invalid, low-confidence and late answers all fall back to nothing', async () => {
  const good = await consultExperienceGate(answer({ entries: [entry()], reason: 'one parameter' }), context());
  assert.equal(good.fallback, false); assert.equal(good.entries.length, 1); assert.equal(good.model, 'test/fast'); assert.equal(good.reason, 'one parameter');
  assert.equal((await consultExperienceGate(undefined, context())).reason, 'fallback:gate_unavailable');
  assert.equal((await consultExperienceGate(async () => ({ unavailable: 'gate_unavailable' }), context())).reason, 'fallback:gate_unavailable');
  assert.equal((await consultExperienceGate(async () => { throw new Error('boom'); }, context())).reason, 'fallback:gate_failed');
  assert.equal((await consultExperienceGate(answer('nothing structured'), context())).reason, 'fallback:invalid_answer');
  const low = await consultExperienceGate(answer({ entries: [entry({ confidence: 0.2 })] }), context());
  assert.equal(low.reason, 'fallback:low_confidence'); assert.equal(low.rejectedInvalid, 1); assert.deepEqual(low.entries, []);
  const empty = await consultExperienceGate(answer({ entries: [], reason: 'nothing to keep' }), context());
  assert.equal(empty.fallback, false, 'an explicit empty answer is a valid decision, not a fallback'); assert.deepEqual(empty.entries, []);
  let aborted = false;
  const late = await consultExperienceGate((_input, signal) => new Promise(resolve => {
    const slow = setTimeout(() => resolve({ text: JSON.stringify({ entries: [entry()] }) }), 500);
    signal.addEventListener('abort', () => { aborted = true; clearTimeout(slow); resolve({ text: JSON.stringify({ entries: [entry()] }) }); });
  }), context(), { ...DEFAULT_EXPERIENCE_GATE_SETTINGS, timeoutMs: 30 });
  assert.equal(late.reason, 'fallback:timeout'); assert.equal(aborted, true, 'the late call is aborted'); assert.deepEqual(late.entries, []);
  assert.ok(late.latencyMs >= 25 && late.latencyMs < 1000);
});

test('timeouts (2026-09-29): capture is off the critical path and waits 45 s by default; the environment can move the bound; a scripted slow model inside it is captured', async () => {
  assert.equal(DEFAULT_EXPERIENCE_GATE_SETTINGS.timeoutMs, 45_000, 'measured 5.9–7.8 s in production; the old 1500 ms made every capture fall back');
  assert.equal(experienceGateSettingsFromEnv({}).timeoutMs, 45_000);
  assert.equal(experienceGateSettingsFromEnv({ AIMO_EXPERIENCE_CAPTURE_TIMEOUT_MS: '60000' }).timeoutMs, 60_000);
  assert.equal(experienceGateSettingsFromEnv({ AIMO_EXPERIENCE_CAPTURE_TIMEOUT_MS: '10' }).timeoutMs, 1_000, 'bounded below');
  assert.equal(experienceGateSettingsFromEnv({ AIMO_EXPERIENCE_CAPTURE_TIMEOUT_MS: 'soon' }).timeoutMs, 45_000, 'junk keeps the default');
  assert.equal(experienceGateSettingsFromEnv({ AIMO_EXPERIENCE_CAPTURE_TIMEOUT_MS: '9999999' }).timeoutMs, 600_000, 'bounded above');
  // A model slower than a short bound (scaled down: a 120 ms answer against 40 ms, then against 1 s).
  const slow: ExperienceGatePort = (_input, signal) => new Promise((resolve, reject) => { const timer = setTimeout(() => resolve({ text: JSON.stringify({ entries: [entry()] }), model: 'test/slow' }), 120); signal.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('aborted')); }); });
  assert.equal((await consultExperienceGate(slow, context(), { ...DEFAULT_EXPERIENCE_GATE_SETTINGS, timeoutMs: 40 })).reason, 'fallback:timeout');
  const captured = await consultExperienceGate(slow, context(), { ...DEFAULT_EXPERIENCE_GATE_SETTINGS, timeoutMs: 1_000 });
  assert.equal(captured.fallback, false); assert.equal(captured.entries.length, 1); assert.ok(captured.latencyMs >= 100);
});

test('abort: the service closing aborts the consultation at once; the late answer is discarded; an aborted signal never calls the model', async () => {
  const closing = new AbortController(); let lateAnswered = false, aborted = false;
  const port: ExperienceGatePort = (_input, signal) => new Promise(resolve => {
    signal.addEventListener('abort', () => { aborted = true; });
    setTimeout(() => { lateAnswered = true; resolve({ text: JSON.stringify({ entries: [entry()] }) }); }, 150);
  });
  const started = Date.now(), pending = consultExperienceGate(port, context(), DEFAULT_EXPERIENCE_GATE_SETTINGS, closing.signal);
  setTimeout(() => closing.abort(), 20);
  const decision = await pending;
  assert.equal(decision.reason, 'fallback:aborted'); assert.deepEqual(decision.entries, []); assert.ok(Date.now() - started < 140, 'no wait for the model');
  assert.equal(aborted, true, 'the model call sees the abort');
  await new Promise(resolve => setTimeout(resolve, 170)); assert.equal(lateAnswered, true, 'the answer came later and was discarded');
  let called = false;
  assert.equal((await consultExperienceGate(async () => { called = true; return { text: '{}' }; }, context(), DEFAULT_EXPERIENCE_GATE_SETTINGS, closing.signal)).reason, 'fallback:aborted');
  assert.equal(called, false);
});

test('Pi port: the capture call asks for minimal reasoning (not the preset thinking level) on the fast-tier model, text only', async () => {
  const calls: { model: unknown; context: any; options: any }[] = [];
  const model = { provider: 'openai-codex', id: 'gpt-6-luna', api: 'openai-codex-responses', input: ['text', 'image'], reasoning: true };
  const runtime = { getModel: (provider: string, id: string) => provider === model.provider && id === model.id ? model : undefined, hasConfiguredAuth: () => true,
    completeSimple: async (m: unknown, c: unknown, options: unknown) => { calls.push({ model: m, context: c, options }); await new Promise(resolve => setTimeout(resolve, 30)); return { content: [{ type: 'text', text: JSON.stringify({ entries: [entry()] }) }] }; } };
  const policy = { revision: 'r', allowed: [{ provider: 'openai-codex', id: 'gpt-6-luna' }], aliases: { 'routine-luna': { provider: 'openai-codex', id: 'gpt-6-luna' } }, presets: { routine: { model: 'routine-luna', thinkingLevel: 'max' } }, tiers: { fast: 'routine' } } as unknown as WorkerModelPolicy;
  const port = createPiExperienceGatePort({ runtime: async () => runtime as unknown as ModelRuntime, policy });
  const decision = await consultExperienceGate(port, context(), { ...DEFAULT_EXPERIENCE_GATE_SETTINGS, timeoutMs: 1_000 });
  assert.equal(decision.fallback, false); assert.equal(decision.model, 'openai-codex/gpt-6-luna');
  assert.equal(calls.length, 1); assert.equal(calls[0]!.options.reasoning, GATE_REASONING); assert.equal(GATE_REASONING, 'minimal');
  assert.equal(calls[0]!.options.maxTokens, 1200); assert.ok(calls[0]!.options.signal instanceof AbortSignal);
  assert.deepEqual(calls[0]!.context.messages[0].content.map((part: { type: string }) => part.type), ['text']);
});
