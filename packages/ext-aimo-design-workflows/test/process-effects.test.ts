// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
for (const boundary of ['before-allocation', 'allocation', 'dispatch', 'receipt']) test('T1/D1: process exit at ' + boundary + ' preserves the DAG and execution identity', () => {
  const directory = mkdtempSync(join(import.meta.dirname, '.crash-'));
  try {
    const path = join(directory, 'tasks.sqlite'), runner = join(import.meta.dirname, 'crash-runner.ts');
    const crashed = spawnSync(process.execPath, ['--import', 'tsx', runner, path, boundary], { encoding: 'utf8', timeout: 15000 });
    assert.equal(crashed.status, 77, crashed.stderr + crashed.stdout);
    const resumed = spawnSync(process.execPath, ['--import', 'tsx', runner, path, 'none'], { encoding: 'utf8', timeout: 15000 });
    assert.equal(resumed.status, 0, resumed.stderr + resumed.stdout);
    const ledger = JSON.parse(readFileSync(path + '.ledger', 'utf8'));
    assert.equal(ledger.executions.length, boundary === 'before-allocation' ? 0 : 2);
    assert.equal(ledger.admitted.filter((id: string) => id === 'workflow:a').length, boundary === 'before-allocation' || boundary === 'allocation' ? 0 : 1);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
