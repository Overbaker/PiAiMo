// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPiHostDeliveryPort, consultHostDelivery, hostDeliveryPrompt, hostDeliveryEnabled, hostDeliveryRequired, DEFAULT_HOST_DELIVERY_SETTINGS } from '../src/decisions/host-delivery.js';
const input = { intent: 'Move the roof upward', workingSet: { entries: [{ role: 'edit', provenance: 'implicit', label: 'Roof' }] } };
const answer = (option: string, confidence: unknown = 1) => async () => ({ text: JSON.stringify({ option, confidence }) });

test('host delivery accepts only enumerated confident decisions and records trace fields', async () => {
  assert.deepEqual(DEFAULT_HOST_DELIVERY_SETTINGS, { timeoutMs: 8000, threshold: 0.7 });
  for (const [option, confidence, required] of [['requires_host_write', .7, true], ['requires_host_write', .699, false], ['no_host_write', 1, false], ['uncertain', 1, false], ['invalid', 1, false], ['requires_host_write', null, false], ['requires_host_write', 2, false]] as const) {
    const result = await consultHostDelivery(answer(option, confidence), input);
    assert.equal(hostDeliveryRequired(result), required);
    assert.equal(result.gate, 'host_delivery'); assert.match(result.inputDigest, /^sha256:/); assert.ok(result.at); assert.ok(result.latencyMs >= 0);
  }
});

test('timeout, error, malformed and missing ports add no obligation; late answers are discarded', async () => {
  let release!: (value: { text: string }) => void;
  const pending = new Promise<{ text: string }>(resolve => { release = resolve; });
  const keepAlive = setInterval(() => {}, 1000);
  try {
    let signal!: AbortSignal;
    const result = await consultHostDelivery(async (_input, value) => { signal = value; return pending; }, input, { timeoutMs: 5, threshold: .7 });
    assert.equal(result.reason, 'fallback:timeout'); assert.equal(signal.aborted, true);
    release({ text: '{"option":"requires_host_write","confidence":1}' });
    await pending; assert.equal(hostDeliveryRequired(result), false);
    for (const port of [undefined, async () => { throw Error('down'); }, async () => ({ text: 'bad' })]) {
      const fallback = await consultHostDelivery(port, input);
      assert.equal(fallback.fallback, true); assert.equal(hostDeliveryRequired(fallback), false);
    }
  } finally { clearInterval(keepAlive); }
});

test('configuration defaults enabled and prompt excludes file content', () => {
  assert.equal(hostDeliveryEnabled({}), true); assert.equal(hostDeliveryEnabled({ AIMO_DECISION_HOST_DELIVERY: '0' }), false);
  const prompt = hostDeliveryPrompt({ ...input, workingSet: { ...input.workingSet, content: 'SECRET' } } as any);
  assert.ok(prompt.system.includes('requires_host_write')); assert.ok(prompt.user.includes('Roof')); assert.ok(!prompt.user.includes('SECRET'));
});

test('seeded decisions only add obligations (E7 a-c remain true)', async () => {
  let seed = 2319;
  for (let i = 0; i < 128; i++) {
    seed = seed * 16807 % 2147483647;
    const option = ['requires_host_write', 'no_host_write', 'uncertain', 'invalid'][seed % 4]!;
    const decision = await consultHostDelivery(answer(option, (seed % 101) / 100), input);
    for (const facts of [[true, false, false], [false, true, false], [false, false, true], [false, false, false]]) {
      const before = facts.some(Boolean);
      assert.equal(before || hostDeliveryRequired(decision), before || (option === 'requires_host_write' && (seed % 101) / 100 >= .7));
    }
  }
});


test('production port uses the configured fast tier, bounded text-only prompt and abort signal', async () => {
  const model = { provider: 'fixture', id: 'fast' };
  let calls = 0;
  const controller = new AbortController();
  const runtime = {
    getModel: (provider: string, id: string) => { assert.equal(provider, model.provider); assert.equal(id, model.id); return model; },
    hasConfiguredAuth: () => true,
    completeSimple: async (selected: unknown, context: any, settings: any) => {
      calls++; assert.equal(selected, model); assert.equal(settings.signal, controller.signal);
      assert.equal(settings.maxTokens, 400); assert.equal(settings.reasoning, 'low');
      assert.equal(context.messages[0].content.length, 1); assert.equal(context.messages[0].content[0].type, 'text');
      return { content: [{ type: 'text', text: '{"option":"requires_host_write","confidence":0.8}' }] };
    },
  };
  const port = createPiHostDeliveryPort({ runtime: async () => runtime as any,
    policy: { revision: 'r', allowed: [model], aliases: { fast: model }, fastModel: 'fast' } });
  const result = await port(input, controller.signal);
  assert.equal(calls, 1); assert.equal((result as any).model, 'fixture/fast');
  controller.abort(); await assert.rejects(port(input, controller.signal)); assert.equal(calls, 1);
});
