// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { contextEconomy, LOW_CACHE_TURNS, recordDiagnostic } from '../src/workflow-metrics.js';
import type { RunMetrics } from '../src/workflow-metrics.js';

const fresh = (): RunMetrics => ({ modelTurns: 0, invalidToolCalls: 0 });
const turn = (metrics: RunMetrics, inputTokens: number, cacheReadTokens: number, outputTokens = 100) =>
  recordDiagnostic(metrics, { kind: 'model', durationMs: 10, inputTokens, cacheReadTokens, outputTokens });

test('D8 a cache that never grows while the conversation does is flagged', () => {
  const metrics = fresh();
  // The 2026-09-14 session, to scale: 60 turns, cacheRead pinned at exactly 11,392 while billed
  // input climbs from 13,344 to ~153,000.
  const turns = 60;
  let input = 13_344;
  for (let index = 0; index < turns; index++) { turn(metrics, input, 11_392); input += 2_300; }

  const economy = contextEconomy(metrics);
  assert.equal(economy.lowCacheWarning, true);
  assert.ok(economy.lowCacheTurns >= LOW_CACHE_TURNS);
  assert.equal(economy.cacheReadTokens, 11_392 * turns);
  assert.equal(economy.modelTurns, turns);
  // The observed session billed 4.44M input against 0.67M cached: about 15%.
  assert.ok(economy.cacheReadRatio < 0.2, 'the ratio must show how little of the bill came from cache, got ' + economy.cacheReadRatio);
});

test('D8 a cache that grows with the conversation is not flagged', () => {
  const metrics = fresh();
  let input = 2_000; let cache = 11_392;
  for (let index = 0; index < LOW_CACHE_TURNS + 5; index++) { turn(metrics, input, cache); cache += 4_000; }

  const economy = contextEconomy(metrics);
  assert.equal(economy.lowCacheWarning, false);
  assert.equal(economy.lowCacheTurns, 0);
  assert.ok(economy.cacheReadRatio > 0.8, 'a working cache dominates the bill');
});

test('D8 a flat cache on a conversation that is not growing is not a fault', () => {
  const metrics = fresh();
  // Same input each turn: nothing new to cache, so a flat cacheRead says nothing.
  for (let index = 0; index < LOW_CACHE_TURNS + 5; index++) turn(metrics, 5_000, 11_392);
  assert.equal(contextEconomy(metrics).lowCacheWarning, false);
});

test('D8 a single recovered turn resets the streak', () => {
  const metrics = fresh();
  let input = 10_000;
  for (let index = 0; index < LOW_CACHE_TURNS - 1; index++) { turn(metrics, input, 11_392); input += 1_000; }
  assert.equal(contextEconomy(metrics).lowCacheWarning, false);
  turn(metrics, (input += 1_000), 40_000);
  assert.equal(contextEconomy(metrics).lowCacheTurns, 0, 'a cache that grew once means the prefix is being reused again');
});

test('D8 an empty run reports zeroes rather than NaN', () => {
  const economy = contextEconomy(fresh());
  assert.deepEqual(economy, { modelTurns: 0, inputTokens: 0, cacheReadTokens: 0, outputTokens: 0, cacheReadRatio: 0, lowCacheTurns: 0, lowCacheWarning: false });
});

test('D8 input and cache reads are counted separately, not merged', () => {
  const metrics = fresh();
  turn(metrics, 1_000, 500, 50);
  turn(metrics, 2_000, 700, 60);
  const economy = contextEconomy(metrics);
  // Merging them, as the previous telemetry did, made the split unobservable.
  assert.equal(economy.inputTokens, 3_000);
  assert.equal(economy.cacheReadTokens, 1_200);
  assert.equal(economy.outputTokens, 110);
  assert.equal(economy.cacheReadRatio, 1_200 / 4_200);
});

test('D8 a provider that reports no cache figure is counted as no cache, not as missing data', () => {
  const metrics = fresh();
  recordDiagnostic(metrics, { kind: 'model', durationMs: 5, inputTokens: 1_000, outputTokens: 10 });
  const economy = contextEconomy(metrics);
  assert.equal(economy.cacheReadTokens, 0);
  assert.equal(economy.cacheReadRatio, 0);
  assert.equal(economy.modelTurns, 1);
});
