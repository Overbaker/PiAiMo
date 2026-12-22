// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { WorkflowRunsDoc } from '../src/index.js';
import { fixture, frozenOf, nodeOf, context, type State } from './support.js';
const [path, boundary] = process.argv.slice(2), ledgerPath = path + '.ledger';
const stored = existsSync(ledgerPath) ? JSON.parse(readFileSync(ledgerPath, 'utf8')) : { executions: [], admitted: [], finished: [], generations: [] };
const state: State = { ...stored, executions: new Map(stored.executions), generations: new Map(stored.generations), projections: [], ...(boundary !== 'none' ? { crash: boundary as State['crash'] } : {}) };
const save = () => writeFileSync(ledgerPath, JSON.stringify({ executions: [...state.executions], admitted: state.admitted, finished: state.finished, generations: [...state.generations] }));
state.reached = () => { save(); process.exit(77); };
if (boundary === 'none') for (const execution of state.executions.values()) if (!execution.receipt) {
  execution.receipt = { receiptId: execution.executionId + ':receipt', outcome: 'succeeded', generation: 1, artifacts: [], report: {} };
  state.generations.set('A', 1);
}
const storage = await openNodeSqliteStorage(path!);
const f = await fixture({ storage, state });
await f.runtime.start(frozenOf([nodeOf('a', 'A', true), nodeOf('b', 'A', true, ['a'])]), 'request');
await f.conversation.waitForIdle(context); save();
const run = (await f.harness.snapshot(WorkflowRunsDoc, f.conversation.id, context))!.runs['run-1']!;
if (boundary === 'none') {
  if (state.executions.size === 0 && run.state !== 'failed') throw new Error('unallocated dispatch must fail closed');
  if (state.executions.size > 0 && (state.executions.size !== 2 || run.state !== 'completed' || state.admitted.filter(id => id === 'workflow:a').length > 1)) throw new Error('effect replay or lost dependent');
}
await f.harness.close(context); await storage.close(context);
