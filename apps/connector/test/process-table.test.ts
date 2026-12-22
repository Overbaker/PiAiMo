// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { createProcessTableProbe } from '../src/process-table.js';
import { compareHostProcess, observeHostProcess } from '../src/host-process.js';

const started = '2026-01-01T00:00:00.000Z';
const target = { kind: 'host_selector' as const, deviceId: 'device', hostInstanceId: '00000000-0000-4000-8000-000000000001', targetKind: 'Grasshopper' as const, scope: 'Host' as const };
const original = { hostInstanceId: target.hostInstanceId, processId: 123, processStartUtc: started, imagePath: 'D:\\Rhino\\Rhino.exe' };

test('Windows process query is bounded, PID-specific and uses the resolved system directory without policy changes', async () => {
  const probe = createProcessTableProbe({ platform: 'win32', systemRoot: 'D:\\Windows', run: async (file, args, limits) => {
    assert.equal(file, 'D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    assert.ok(args.includes('-NoProfile')); assert.ok(args.includes('-NonInteractive'));
    assert.ok(!args.includes('-ExecutionPolicy'));
    assert.match(args.at(-1)!, /Get-CimInstance -ClassName Win32_Process -Filter 'ProcessId = 123'/);
    assert.match(args.at(-1)!, /ErrorActionPreference='Stop'/);
    assert.equal(limits.timeout, 4000); assert.equal(limits.maxBuffer, 16384); assert.equal(limits.windowsHide, true);
    return { stdout: JSON.stringify({ state: 'alive', processId: 123, processStartUtc: started, imagePath: original.imagePath }), stderr: '' };
  } });
  assert.deepEqual(await probe(123), { state: 'alive', processId: 123, processStartUtc: started, imagePath: original.imagePath });
});

for (const fixture of [
  { stdout: '', stderr: '' },
  { stdout: '[]', stderr: '' },
  { stdout: JSON.stringify({ state: 'exited', processId: 321 }), stderr: '' },
  { stdout: JSON.stringify({ state: 'alive', processId: 123 }), stderr: '' },
  { stdout: JSON.stringify({ state: 'exited', processId: 123, processStartUtc: started }), stderr: '' },
  { stdout: JSON.stringify({ state: 'exited', processId: 123 }), stderr: 'query failed' },
  new Error('Get-CimInstance unavailable'),
  Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }),
]) test(`failed or malformed OS process lookup remains unknown: ${JSON.stringify(fixture)}`, async () => {
  const probe = createProcessTableProbe({ platform: 'win32', systemRoot: 'D:\\Windows', run: async () => {
    if (fixture instanceof Error) throw fixture;
    return fixture;
  } });
  assert.deepEqual(await probe(123), { state: 'unknown', processId: 123 });
});

test('only a successful explicit exited reply proves PID absence', async () => {
  const probe = createProcessTableProbe({ platform: 'win32', systemRoot: 'D:\\Windows', run: async () => ({ stdout: '{"state":"exited","processId":123}', stderr: '' }) });
  assert.equal(compareHostProcess(target, original, await probe(123)), 'replaced');
});

test('unsupported platforms, missing system root and invalid PIDs never launch a probe', async () => {
  let calls = 0;
  const run = async () => { calls++; return { stdout: '', stderr: '' }; };
  for (const options of [{ platform: 'linux', systemRoot: 'D:\\Windows', run }, { platform: 'win32', systemRoot: '', run }])
    assert.equal((await createProcessTableProbe(options)(123)).state, 'unknown');
  const probe = createProcessTableProbe({ platform: 'win32', systemRoot: 'D:\\Windows', run });
  for (const pid of [0, -1, 1.5, NaN, 0x100000000]) assert.equal((await probe(pid)).state, 'unknown');
  assert.equal(calls, 0);
});

test('creation time is required; image path corroborates but never independently proves replacement', () => {
  assert.equal(compareHostProcess(target, original, { state: 'alive', processId: 123, processStartUtc: started, imagePath: 'd:/rhino/RHINO.EXE' }), 'same');
  assert.equal(compareHostProcess(target, original, { state: 'alive', processId: 123, processStartUtc: started, imagePath: 'D:\\Other.exe' }), 'unknown');
  assert.equal(compareHostProcess(target, original, { state: 'alive', processId: 123, processStartUtc: '2026-01-02T00:00:00Z', imagePath: original.imagePath }), 'replaced');
  assert.equal(compareHostProcess(target, undefined, { state: 'exited', processId: 123 }), 'unknown');
});


test('reported process image paths are retained in the durable host observation when available', () => {
  const observed = observeHostProcess(target, [{ HostInstanceId: target.hostInstanceId, Kind: 'Grasshopper', State: 'Ready', ProcessId: 123, ProcessStartUtc: started, ExecutablePath: original.imagePath }]);
  assert.deepEqual(observed, original);
});
