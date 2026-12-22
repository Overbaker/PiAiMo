// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { Type } from '@aimo/host-api';
import { defineTool, fauxAssistantMessage, fauxToolCall } from '../../../../packages/durable-host/test/pi-support.js';
import { fixture, context, packageOf } from '../../../../packages/ext-aimo-workers/test/support.js';


test('T1: worker joins and duplicate delegation neither repeat nor erase an admitted host effect', async () => {
  await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 5 }), fc.boolean(), async (replays, failure) => {
    const ledger = new Map<string, { executionId: string; result: string }>(); let dispatches = 0;
    const tool = defineTool({ name: 'aimo_execute', parameters: Type.Object({}), replay: 'unsafe',
      async execute(_args, api) {
        const identity = `${api.taskId}:${api.callId}`;
        if (!ledger.has(identity)) { dispatches++; ledger.set(identity, { executionId: identity, result: 'applied' }); }
        if (failure) throw new Error('lost_receipt_after_dispatch');
        return { content: [{ type: 'text', text: JSON.stringify(ledger.get(identity)) }] };
      } });
    const f = await fixture({ tools: [tool], response: [fauxAssistantMessage(fauxToolCall('aimo_execute', {}, { id: 'host-effect' }), { stopReason: 'toolUse' }), fauxAssistantMessage('done')] });
    try {
      await f.delegate(); f.harness.resume(); await f.conversation.waitForIdle(context);
      for (let replay = 0; replay < replays; replay++) await f.delegate();
      await f.conversation.abort(context, { background: true });
      assert.equal(dispatches, 1); assert.equal(ledger.size, 1);
      assert.equal([...ledger.values()][0]!.result, 'applied');
    } finally { await f.harness.close(context); }
  }), { numRuns: 10 });
});

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
for (const mode of ['resume', 'abort']) test(`T1: process crash after host dispatch then ${mode} retains exactly one effect`, () => {
  const directory = mkdtempSync(join(import.meta.dirname, '.effect-'));
  try {
    const runner = new URL('../../../../packages/ext-aimo-workers/test/effect-crash-runner.ts', import.meta.url).pathname;
    const path = join(directory, 'state.sqlite'), ledger = join(directory, 'effects.json');
    const crashed = spawnSync(process.execPath, ['--import', 'tsx', runner, path, ledger, 'crash'], { encoding: 'utf8', timeout: 15000 });
    assert.equal(crashed.status, 77, crashed.stderr + crashed.stdout);
    assert.equal(JSON.parse(readFileSync(ledger, 'utf8')).length, 1);
    const recovered = spawnSync(process.execPath, ['--import', 'tsx', runner, path, ledger, mode], { encoding: 'utf8', timeout: 15000 });
    assert.equal(recovered.status, 0, recovered.stderr + recovered.stdout);
    assert.equal(JSON.parse(readFileSync(ledger, 'utf8')).length, 1);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

import '../../../../packages/ext-aimo-design-workflows/test/effects.pbt.test.js';
import '../../../../packages/ext-aimo-design-workflows/test/process-effects.test.js';
