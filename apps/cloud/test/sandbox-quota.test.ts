// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import assert from 'node:assert/strict';
import { DockerProjectSandbox } from '../src/sandbox/docker.js';
import { sandboxConfigFromEnv } from '../src/sandbox/config.js';

for (const response of [
  { code: 1, stdout: '1\t/project\n', stderr: 'Permission denied' },
  { code: 0, stdout: '', stderr: '' },
  { code: 0, stdout: 'NaN\t/project\n', stderr: '' },
  { code: 0, stdout: '1\t/project\n2\t/project\n', stderr: '' },
  { code: 0, stdout: '1\t/project\n', stderr: 'du: partial scan' },
  new Error('scan timed out'),
]) test(`failed or partial post-command scan never returns success: ${JSON.stringify(response)}`, async () => {
  const sandbox = new DockerProjectSandbox(sandboxConfigFromEnv({ enabled: false, dataDirectory: join(tmpdir(), 'aimo-quota-unit') }));
  const internal = sandbox as any; internal.config.enabled = true;
  const state = internal.state('subject'); state.usageBytes = 1; state.usageCheckedAt = Date.now();
  internal.ensure = async () => {};
  internal.execOnce = async () => ({ containerGone: false, result: { exitCode: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), timedOut: false } });
  internal.docker = async () => { if (response instanceof Error) throw response; return response; };
  try {
    await assert.rejects(sandbox.exec('subject', ['true']), { code: 'quota_measurement_failed' });
    assert.equal(state.usageBytes, undefined, 'the old lower figure is invalidated');
  } finally { internal.clearIdle(state); }
});

test('a stopped command container is measured independently without replaying its command', async () => {
  const sandbox = new DockerProjectSandbox(sandboxConfigFromEnv({ enabled: false, dataDirectory: join(tmpdir(), 'aimo-quota-unit'), maxProjectBytes: 16 }));
  const internal = sandbox as any; internal.config.enabled = true;
  const state = internal.state('subject'); state.usageBytes = 1; state.usageCheckedAt = Date.now(); state.runningVerifiedAt = Date.now();
  let commands = 0;
  const scans: string[][] = [];
  internal.ensure = async () => {};
  internal.execOnce = async () => { commands++; return { containerGone: false, result: { exitCode: 137, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), timedOut: false } }; };
  internal.docker = async (args: string[]) => {
    scans.push(args);
    return args[0] === 'exec' ? { code: 1, stdout: '', stderr: 'Error response from daemon: container subject is not running' }
      : { code: 0, stdout: '128\t/project\n', stderr: '' };
  };
  try {
    await assert.rejects(sandbox.exec('subject', ['kill', '-9', '-1']), { code: 'sandbox_quota_exceeded' });
    assert.equal(commands, 1);
    assert.equal(state.usageBytes, 128);
    assert.equal(state.runningVerifiedAt, 0);
    const scanner = scans.find(args => args[0] === 'run')!;
    assert.ok(scanner);
    assert.ok(scanner.includes('DAC_READ_SEARCH'));
    assert.ok(scanner.includes('--read-only'));
    assert.ok(scanner.some(arg => arg.endsWith('target=/project,readonly')));
    assert.ok(scanner.includes('none'));
  } finally { internal.clearIdle(state); }
});
