// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const helper = fileURLToPath(new URL('./worker-batch-overlap-process.ts', import.meta.url));
const run = (directory: string, mode: string) => new Promise<{ code: number | null; stderr: string }>((resolve, reject) => {
  const child = spawn(process.execPath, ['--import', 'tsx', helper, directory, mode], { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = ''; child.stderr.on('data', chunk => { stderr += chunk; }); child.on('error', reject); child.on('close', code => resolve({ code, stderr }));
});
for (const [mode, exit] of [['started', 71], ['response', 72], ['publication', 73], ['delivery', 74]] as const) test(`overlap SQLite process exit at ${mode} preserves admitted identities and never repeats physical requests`, { timeout: 30000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-overlap-crash-'));
  try {
    const first = await run(directory, mode); assert.equal(first.code, exit, first.stderr);
    const recovered = await run(directory, mode === 'delivery' ? 'recover-delivery' : 'recover'); assert.equal(recovered.code, 0, recovered.stderr);
    const result = JSON.parse(readFileSync(join(directory, 'recovered.json'), 'utf8'));
    const trace = readFileSync(join(directory, 'trace.txt'), 'utf8').trim().split('\n');
    assert.equal(result.sdkCalls, 0); assert.equal(result.childCount, 2);
    assert.equal(trace.filter(line => line === 'model:batch-0').length, 1); assert.equal(trace.filter(line => line === 'model:batch-1').length, 1);
    if (mode === 'started') {
      assert.equal(result.outcome, 'failed'); assert.equal(result.entries, 0);
      assert.equal(Object.values(result.reservations).filter((entry: any) => entry.physical === 'unknown' && entry.state === 'running').length, 2);
      assert.equal(trace.some(line => line === 'model:batch-2'), false);
    } else {
      assert.equal(result.outcome, 'completed'); assert.equal(result.entries, 2);
      assert.equal(trace.filter(line => line === 'published:batch-0').length, 1); assert.equal(trace.filter(line => line === 'published:batch-1').length, 1);
      assert.equal(trace.filter(line => line === 'delivered').length, 1); assert.deepEqual(result.outputs.map((output: any) => output.batchId), ['batch-0', 'batch-1']);
    }
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
