// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './durable-conversations-fixture.js';
import { DurableRuns } from '../src/durable/runs.js';
import type { RunRecord } from '../src/records.js';

test('durable parent entries become run metrics and economy, attributed by task and never to a fork', async t => {
  const f = await fixture(); t.after(() => f.close());
  const store = f.service.store;
  const runs = new DurableRuns({ store, unexplainedDirectGenerations: () => 0 } as never, {} as never);
  const run = { durable: true, projectId: f.project.projectId, principalId: 'owner', modelState: 'running', metrics: { modelTurns: 0, invalidToolCalls: 0 },
    run: { runId: 'run', conversationId: 'conversation', phase: 'running', outcome: null } } as unknown as RunRecord;
  store.put('run', 'run', run); store.put('durable_task_run', '10', 'run'); store.put('durable_task_run', '12', 'run');
  const assistant = (id: number, usage: Record<string, number>, durationMs: number) => ({ id, kind: 'pi.assistant', conversationId: 1, byTaskId: 10,
    model: [{ role: 'assistant', provider: 'openai-codex', model: 'gpt-6-astra', usage, durationMs, content: [] }] });
  const tool = (id: number, toolName: string, durationMs: number, isError = false) => ({ id, kind: 'pi.tool-result', conversationId: 1, byTaskId: 12,
    model: [{ role: 'toolResult', toolCallId: 'call-' + id, toolName, durationMs, isError, content: [] }] });
  runs.observeEntry('conversation', assistant(1, { input: 2000, cacheRead: 70000, output: 400, reasoning: 0 }, 34500) as never);
  runs.observeEntry('conversation', tool(2, 'aimo_local_agent', 973) as never);
  runs.observeEntry('conversation', tool(3, 'write', 200) as never);
  runs.observeEntry('conversation', assistant(4, { input: 300, cacheRead: 72000, output: 50, reasoning: 10 }, 5800) as never);
  runs.observeEntry('conversation', tool(5, 'aimo_local_agent', 60100, true) as never);
  runs.observeEntry('fork', assistant(6, { input: 9, cacheRead: 9, output: 9 }, 9) as never);
  runs.observeEntry('conversation', { id: 7, kind: 'pi.assistant', conversationId: 1, byTaskId: 99, model: [] } as never);

  const after = store.require<RunRecord>('run', 'run');
  assert.equal(after.metrics.modelTurns, 2);
  assert.deepEqual(after.metrics.tokens, { input: 2300, output: 450, reasoning: 10, cacheRead: 142000 });
  assert.deepEqual(after.metrics.tools?.aimo_local_agent, { calls: 2, errors: 1, sdkRejections: 0, totalMs: 61073 });
  const economy = after.run.contextEconomy!;
  assert.equal(economy.modelTurns, 2); assert.equal(economy.cacheReadTokens, 142000);
  assert.ok(Math.abs(economy.cacheReadRatio - 142000 / 144300) < 1e-9);
  const cooperation = after.run.cooperationEconomy!;
  assert.equal(cooperation.toolBearingRequests, 2); assert.equal(cooperation.singleCallRequests, 1);
  assert.equal(cooperation.decisionModelMs, 40300); assert.equal(cooperation.partial, false);
});
