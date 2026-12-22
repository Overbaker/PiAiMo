// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cooperationEconomy, toolRole, WORKER_WAIT_CAP_MS, type PiDiagnostic, type RunMetrics } from '../src/workflow-metrics.js';
import { id } from '../src/store.js';

interface Fixture { label: string; dropped: number; events: PiDiagnostic[] }
const fixtures = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'cooperation-runs.json'), 'utf8')) as Record<string, Fixture>;
const metricsOf = (key: string): RunMetrics => ({ modelTurns: 0, invalidToolCalls: 0, trace: { events: fixtures[key]!.events, dropped: fixtures[key]!.dropped } });
const tool = (requestId: string, name: string, durationMs = 1): PiDiagnostic => ({ kind: 'tool', requestId, name, durationMs, isError: false, source: 'cloud' });
const model = (requestId: string, durationMs: number, outputTokens = 0): PiDiagnostic => ({ kind: 'model', requestId, durationMs, inputTokens: 0, outputTokens });
const metrics = (events: PiDiagnostic[], dropped = 0): RunMetrics => ({ modelTurns: 0, invalidToolCalls: 0, trace: { events, dropped } });

test('a real run reports its single-call density and keeps ordered host writes out of the batching count', () => {
  const economy = cooperationEconomy(metricsOf('c2c84c42'));
  assert.equal(economy.toolBearingRequests, 41);
  assert.equal(economy.singleCallRequests, 37, '37 of 41 tool-bearing turns carried exactly one call');
  assert.ok(Math.abs(economy.singleCallShare - 37 / 41) < 1e-9);
  assert.deepEqual(economy.batchableChains, [
    { name: 'aimo_read_artifact', turns: 2 }, { name: 'todo', turns: 2 }, { name: 'todo', turns: 2 },
  ]);
  assert.equal(economy.batchableChainTurns, 6);
  assert.ok(economy.batchableChains.every(chain => chain.name !== 'aimo_execute'), 'host writes are ordered by design, not a missed batch');
  assert.deepEqual(economy.sequentialChains, [
    { name: 'aimo_execute', turns: 2 }, { name: 'aimo_execute', turns: 2 }, { name: 'aimo_execute', turns: 2 },
  ], 'execute chains are still reported, separately');
  assert.equal(economy.partial, false);
});

test('waits that consumed their whole budget are the run\'s polling turns, and the delegate turn carries its instruction cost', () => {
  const economy = cooperationEconomy(metricsOf('966831a9'));
  assert.equal(economy.pollingTurns, 2, 'two result waits hit the cap and observed no terminal transition');
  assert.equal(economy.delegationOutputTokens, 1867, 'writing the delegation instruction is delegation overhead');
  assert.ok(economy.delegationModelMs > 0 && economy.delegationModelMs < economy.decisionModelMs, 'delegation is a share of decision time, not a separate axis');
  assert.deepEqual(economy.batchableChains.find(chain => chain.name === 'aimo_subagent_results'), { name: 'aimo_subagent_results', turns: 3 });
});

test('classification comes from the call, not from the tool guidance text of the day', () => {
  const sequence: [string, string][] = [['r1', 'aimo_read_artifact'], ['r2', 'aimo_create_program'], ['r3', 'aimo_execute']];
  const withRole = sequence.flatMap(([id, name]) => [model(id, 1000, 50), { ...tool(id, name), role: toolRole(name) } as PiDiagnostic]);
  const withoutRole = sequence.flatMap(([id, name]) => [model(id, 1000, 50), tool(id, name)]);
  const recorded = cooperationEconomy(metrics(withRole));
  const inferred = cooperationEconomy(metrics(withoutRole));
  assert.deepEqual(recorded, inferred, 'a record written before the role was stored classifies identically');
  assert.equal(recorded.generationModelMs, 1000, 'only the program turn is generation-shaped');
  assert.equal(recorded.decisionModelMs, 2000);
  assert.equal(toolRole('aimo_create_code'), 'generation');
  assert.equal(toolRole('aimo_visual_review'), 'decision');
  assert.equal(toolRole('unregistered'), 'decision');
});

test('offline recomputation of a persisted record matches, and a truncated trace says so', () => {
  const first = cooperationEconomy(metricsOf('c2c84c42'));
  const roundTripped = JSON.parse(JSON.stringify(metricsOf('c2c84c42'))) as RunMetrics;
  assert.deepEqual(cooperationEconomy(roundTripped), first, 'the same persisted record yields the same values offline');
  assert.equal(cooperationEconomy(metrics([tool('r1', 'todo')], 12)).partial, true);
  assert.equal(cooperationEconomy({ modelTurns: 0, invalidToolCalls: 0 }).partial, true, 'no trace is not an all-clear');
});

test('a turn with no tool call is final text, and a query below the wait cap is not counted as polling', () => {
  const economy = cooperationEconomy(metrics([
    model('r1', 5000), // no tools: the closing message
    model('r2', 1000), tool('r2', 'aimo_subagent_results', WORKER_WAIT_CAP_MS - 5000),
  ]));
  assert.equal(economy.finalTextModelMs, 5000);
  assert.equal(economy.toolBearingRequests, 1);
  assert.equal(economy.pollingTurns, 0, 'a query that returned early may have learned something; this measure is a floor');
});

test('a saved run carries the same cooperation economy the pure function derives from its metrics', async t => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { credentialHash } = await import('../src/auth.js');
  const { AiMoSessionService } = await import('../src/sessions.js');
  const directory = mkdtempSync(join(tmpdir(), 'aimo-cooperation-'));
  const service = new AiMoSessionService({
    dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:3000',
    accounts: [{ principalId: 'alice', accountName: 'alice', displayName: 'Alice', credentialHash: credentialHash('test-only') }],
    piFactory: { history: () => [], open: async options => ({
      prompt: async () => {
        // One generation turn and two consecutive single-call read turns.
        options.callbacks.diagnostic(model('r1', 4000, 1500));
        options.callbacks.diagnostic({ ...tool('r1', 'aimo_create_code'), role: toolRole('aimo_create_code') } as PiDiagnostic);
        for (const request of ['r2', 'r3']) {
          options.callbacks.diagnostic(model(request, 1000, 40));
          options.callbacks.diagnostic({ ...tool(request, 'aimo_read_artifact'), role: toolRole('aimo_read_artifact') } as PiDiagnostic);
        }
      }, abort: async () => {}, dispose() {},
    }) },
  });
  t.after(() => { service.close?.(); rmSync(directory, { recursive: true, force: true }); });
  const actor = service.auth.authenticate('aimo_session=' + service.auth.login('alice', 'test-only').sessionId, undefined);
  const project = service.createProject(actor, 'Cooperation economy');
  const conversation = service.createConversation(actor, project.projectId, { title: 'economy' });
  const receipt = service.submit(actor, conversation.conversationId, { clientRequestId: id(), intent: 'Record cooperation economy.', boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
  // submit() schedules the loop on setImmediate; wait for the turn to settle.
  const settled = new Set(['terminal', 'interrupted', 'recovery_required', 'waiting_input']);
  const deadline = Date.now() + 10_000;
  while (!settled.has(service.getRun(actor, receipt.runId).run.phase)) {
    if (Date.now() >= deadline) throw new Error('run did not settle: ' + service.getRun(actor, receipt.runId).run.phase);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  const record = service.store.require<{ metrics: RunMetrics; run: { cooperationEconomy?: unknown } }>('run', receipt.runId);
  assert.ok(record.run.cooperationEconomy, 'the saved run carries the field');
  assert.deepEqual(record.run.cooperationEconomy, cooperationEconomy(record.metrics, { directGenerationsWithoutReason: 0 }));
  const economy = record.run.cooperationEconomy as ReturnType<typeof cooperationEconomy>;
  assert.equal(economy.generationModelMs, 4000);
  assert.deepEqual(economy.batchableChains, [{ name: 'aimo_read_artifact', turns: 2 }]);
});
