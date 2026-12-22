// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { LOCAL_TOOL_KINDS } from '@aimo/contracts/executor';
import { assertPinnedShell } from '../src/local-agent/tool-executor.js';
import { pinnedPath, srtSessionConfig } from '../src/local-agent/srt-supervisor.js';
import { evaluateSrtProbe, SrtWindowsSandbox, type SrtProbeFacts } from '../src/local-agent/srt-sandbox.js';
import { PassThrough } from 'node:stream';
import { readFrames, RPC_FRAME_LIMIT, writeFrame } from '../src/local-agent/limits.js';
const env = { SystemRoot: 'C:\\Windows', ProgramFiles: 'D:\\Program Files' };
const facts: SrtProbeFacts = { platform: 'win32', identityOk: true, userProvisioned: true, credPresent: true, wfpState: 'installed', profileGrantState: 'none', gitBash: true, selftest: { rg: true, fd: true, identity: 'srt-sandbox', workspaceWriteAllowed: true, outsideWriteRefused: true, networkRefused: true } };
test('shells must resolve to the pinned absolute Windows paths', () => {
  for (const [kind, path] of [
    ['bash', 'D:\\Program Files\\Git\\bin\\bash.exe'],
    ['powershell', 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'],
    ['powershell', 'D:\\Program Files\\PowerShell\\7\\pwsh.exe'],
  ] as const) {
    for (const variant of [path, path.toUpperCase(), path.toLowerCase(), path.replaceAll('\\', '/')]) assert.doesNotThrow(() => assertPinnedShell(kind, variant, env));
  }
  for (const [kind, path] of [['bash', 'C:\\Windows\\System32\\bash.exe'], ['bash', 'bash'], ['powershell', 'E:\\tools\\pwsh.exe'], ['powershell', 'pwsh.exe']] as const) assert.throws(() => assertPinnedShell(kind, path, env), /shell_not_pinned/);
  assert.throws(() => assertPinnedShell('bash', 'Git\\bin\\bash.exe', {}), /shell_not_pinned/);
});
test('session mapping grants writes only to a read-write workspace, denies no reads and allows no domains', () => {
  fc.assert(fc.property(fc.constantFrom('C:\\work', 'D:\\', '\\\\server\\share\\project', 'E:\\projects\\a\\'), fc.boolean(), (workspace, readOnly) => {
    const config = srtSessionConfig({ workspace, readOnly, srtWinPath: 'D:\\app\\srt-win.exe' });
    assert.deepEqual(config.network, { allowedDomains: [], deniedDomains: [] });
    assert.deepEqual(config.filesystem.allowWrite, readOnly ? [] : [workspace]);
    assert.deepEqual(config.filesystem.denyRead, []);
    assert.deepEqual(config.filesystem.denyWrite, []);
    assert.equal(config.windows?.srtWin?.path, 'D:\\app\\srt-win.exe');
  }));
});
test('PATH includes only existing pinned directories in order', () => {
  const expected = ['C:\\Windows\\System32', 'C:\\Windows', 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0', 'D:\\Program Files\\PowerShell\\7', 'D:\\Program Files\\Git\\bin', 'D:\\Program Files\\Git\\usr\\bin'];
  assert.equal(pinnedPath(env, () => true), expected.join(';'));
  assert.equal(pinnedPath(env, path => path === expected[0] || path === expected[4]), [expected[0], expected[4]].join(';'));
  assert.equal(pinnedPath(env, () => false), '');
  assert.equal(pinnedPath({}, () => true), '');
});
test('probe fails closed for every prerequisite and selftest result', () => {
  const cases: [Partial<SrtProbeFacts>, string][] = [
    [{ platform: 'linux' }, 'sandbox_platform_unsupported'],
    [{ identityOk: false }, 'sandbox_identity_mismatch'],
    [{ userProvisioned: false }, 'sandbox_not_installed'],
    [{ credPresent: false }, 'sandbox_not_installed'],
    [{ wfpState: 'absent' }, 'sandbox_not_installed'],
    [{ wfpState: 'loopback-mismatch' }, 'sandbox_not_installed'],
    ...(['current', 'outdated', 'incomplete', 'unknown'] as const).map(profileGrantState => [{ profileGrantState }, 'sandbox_profile_grant_present'] as [Partial<SrtProbeFacts>, string]),
    [{ selftest: undefined }, 'sandbox_selftest_failed:identity'],
    [{ selftest: { ...facts.selftest!, identity: 'owner' } }, 'sandbox_selftest_failed:identity'],
    [{ selftest: { ...facts.selftest!, outsideWriteRefused: false } }, 'sandbox_selftest_failed:filesystem'],
    [{ selftest: { ...facts.selftest!, workspaceWriteAllowed: false } }, 'sandbox_selftest_failed:filesystem'],
    [{ selftest: { ...facts.selftest!, networkRefused: false } }, 'sandbox_selftest_failed:network'],
  ];
  for (const [overrides, reason] of cases) assert.deepEqual(evaluateSrtProbe({ ...facts, ...overrides }), { available: false, reason });
  for (const wfpState of ['installed', 'cannot-read'] as const) {
    assert.deepEqual(evaluateSrtProbe({ ...facts, wfpState }), { available: true, operations: [...LOCAL_TOOL_KINDS] });
    assert.deepEqual(evaluateSrtProbe({ ...facts, wfpState, gitBash: false }), { available: true, operations: LOCAL_TOOL_KINDS.filter(kind => kind !== 'bash') });
  }
});
test('probe caches for ten minutes and a different pin recomputes', async () => {
  let now = 0; let calls = 0;
  const backend = new SrtWindowsSandbox('C:\\aimo\\local-agent', () => now, async () => { calls++; return facts; });
  const pin = { image: 'sha256:' + 'a'.repeat(64), piVersion: '1.5.0', protocolVersion: 2 as const, validatedAt: '2026-10-23T00:00:00.000Z' };
  const first = await backend.probe(pin); assert.equal(first.available, true); assert.equal(calls, 1);
  assert.equal(first.runtimeDigest, pin.image); assert.equal(first.sandbox, 'srt-windows');
  first.operations!.pop();
  now = 599_999; assert.equal((await backend.probe({ ...pin })).operations!.length, LOCAL_TOOL_KINDS.length); assert.equal(calls, 1);
  now = 600_000; await backend.probe(pin); assert.equal(calls, 2);
  await backend.probe({ ...pin, image: 'sha256:' + 'b'.repeat(64) }); assert.equal(calls, 3);
});
test('concurrent probes share a check and failures also expire', async () => {
  let now = 0; let calls = 0;
  const backend = new SrtWindowsSandbox('C:\\aimo\\local-agent', () => now, async () => { calls++; return { ...facts, credPresent: false }; });
  const results = await Promise.all([backend.probe(), backend.probe()]);
  assert.equal(calls, 1); assert.equal(results[0]!.reason, 'sandbox_not_installed');
  now = 600_000; await backend.probe(); assert.equal(calls, 2);
});
test('P6 frames survive arbitrary chunking and nothing beyond the frame limit is buffered', () => {
  fc.assert(fc.property(fc.array(fc.string({ maxLength: 40 }), { maxLength: 8 }), fc.array(fc.integer({ min: 1, max: 17 }), { minLength: 1, maxLength: 6 }), (texts, cuts) => {
    const input = new PassThrough(); const seen: string[] = []; let failed = false;
    readFrames(input, line => seen.push(line), () => { failed = true; });
    const bytes = Buffer.from(texts.map(text => JSON.stringify({ text })).join('\n') + (texts.length ? '\n' : ''));
    for (let offset = 0, i = 0; offset < bytes.length; i++) { const size = cuts[i % cuts.length]!; input.write(bytes.subarray(offset, offset + size)); offset += size; }
    assert.equal(failed, false); assert.deepEqual(seen.map(line => JSON.parse(line).text), texts);
  }));
  const input = new PassThrough(); let failed = false; let lines = 0;
  readFrames(input, () => { lines++; }, () => { failed = true; });
  input.write(Buffer.alloc(RPC_FRAME_LIMIT, 97)); input.write('\n');
  assert.equal(failed, true); assert.equal(lines, 0);
  const output = new PassThrough();
  assert.throws(() => writeFrame(output, { text: 'x'.repeat(RPC_FRAME_LIMIT) }), /worker_channel_unavailable/);
});

test('P3 availability is exactly the conjunction of sandbox prerequisites', () => {
  const prerequisites = [
    'platform', 'identity', 'user', 'credential', 'wfp', 'profile',
    'selftest', 'selftestIdentity', 'workspaceWrite', 'outsideWrite', 'network',
  ] as const;
  const reasons = new Set([
    'sandbox_platform_unsupported', 'sandbox_identity_mismatch', 'sandbox_not_installed',
    'sandbox_profile_grant_present', 'sandbox_selftest_failed:identity',
    'sandbox_selftest_failed:filesystem', 'sandbox_selftest_failed:network',
  ]);
  fc.assert(fc.property(
    fc.subarray([...prerequisites]), fc.boolean(),
    fc.constantFrom('installed', 'cannot-read'),
    fc.constantFrom('absent', 'loopback-mismatch'),
    fc.constantFrom('current', 'outdated', 'incomplete', 'unknown'),
    (failures, gitBash, goodWfp, badWfp, badProfile) => {
      const failed = new Set(failures);
      const input: SrtProbeFacts = {
        platform: failed.has('platform') ? 'linux' : 'win32',
        identityOk: !failed.has('identity'), userProvisioned: !failed.has('user'),
        credPresent: !failed.has('credential'),
        wfpState: failed.has('wfp') ? badWfp : goodWfp,
        profileGrantState: failed.has('profile') ? badProfile : 'none',
        gitBash,
        selftest: failed.has('selftest') ? undefined : {
          rg: true, fd: true,
          identity: failed.has('selftestIdentity') ? 'owner' : 'SRT-SANDBOX',
          workspaceWriteAllowed: !failed.has('workspaceWrite'),
          outsideWriteRefused: !failed.has('outsideWrite'),
          networkRefused: !failed.has('network'),
        },
      };
      const actual = evaluateSrtProbe(input);
      assert.equal(actual.available, failures.length === 0);
      if (actual.available) {
        assert.equal(actual.reason, undefined);
        assert.deepEqual(actual.operations, LOCAL_TOOL_KINDS.filter(kind => gitBash || kind !== 'bash'));
      } else {
        assert.ok(reasons.has(actual.reason!));
        assert.equal(actual.operations, undefined);
      }
    },
  ), { numRuns: 100 });
});

test('P3 probe recomputes exactly at TTL expiry or a changed pin', async () => {
  const step = fc.record({
    elapsed: fc.oneof(fc.constantFrom(0, 1, 599_999, 600_000, 600_001),
      fc.integer({ min: 0, max: 1_200_000 })),
    pin: fc.integer({ min: 0, max: 4 }),
  });
  await fc.assert(fc.asyncProperty(
    fc.array(step, { maxLength: 20 }), fc.boolean(),
    async (randomSteps, available) => {
      let now = 0;
      let calls = 0;
      const backend = new SrtWindowsSandbox('unused', () => now, async () => {
        calls++;
        return { ...facts, credPresent: available };
      });
      const base = {
        image: 'sha256:' + 'a'.repeat(64), piVersion: '1.5.0',
        protocolVersion: 2 as const, validatedAt: '2026-10-23T00:00:00.000Z',
      };
      const pins = [
        undefined, base, { ...base, image: 'sha256:' + 'b'.repeat(64) },
        { ...base, piVersion: 'different-version' },
        { ...base, validatedAt: '2026-10-24T00:00:00.000Z' },
      ];
      let cachedPin: number | undefined;
      let checkedAt = 0;
      let expectedCalls = 0;
      const steps = [
        { elapsed: 0, pin: 1 }, { elapsed: 599_999, pin: 1 },
        { elapsed: 1, pin: 1 }, { elapsed: 0, pin: 2 },
        { elapsed: 0, pin: 3 }, { elapsed: 0, pin: 4 },
        { elapsed: 0, pin: 0 }, { elapsed: 0, pin: 0 }, ...randomSteps,
      ];
      for (const step of steps) {
        now += step.elapsed;
        if (cachedPin !== step.pin || now - checkedAt >= 600_000) {
          expectedCalls++;
          cachedPin = step.pin;
          checkedAt = now;
        }
        const pin = pins[step.pin];
        const result = await backend.probe(pin && { ...pin });
        assert.equal(calls, expectedCalls);
        assert.equal(result.available, available);
        assert.equal(result.runtimeDigest, pin?.image);
        assert.equal(result.piVersion, pin?.piVersion);
        if (!available) assert.equal(result.reason, 'sandbox_not_installed');
      }
    },
  ), { numRuns: 100 });
});

test('P3 start() refreshes an expired capability observation before launching', async () => {
  let now = 0; let calls = 0; let current: SrtProbeFacts = facts;
  const backend = new SrtWindowsSandbox('C:\\aimo\\local-agent', () => now, async () => { calls++; return current; });
  const pin = { image: 'sha256:' + 'c'.repeat(64), piVersion: '1.5.0', protocolVersion: 2 as const, validatedAt: '2026-10-26T00:00:00.000Z' };
  assert.equal((await backend.probe(pin)).available, true); assert.equal(calls, 1);
  now = 600_001; current = { ...facts, credPresent: false };
  const worker = backend.start({ pin, workspace: { path: 'C:\\work' } as never, start: { scope: { readOnly: false, deviceId: 'd', mcpServerIds: [] }, operation: { kind: 'read', arguments: {} } } as never, container: 'x', servers: [] }, () => assert.fail('no frame expected'));
  assert.equal(await worker.exited, null); assert.equal(calls, 2);
});

test('exploration capabilities require binaries verified inside the sandbox', () => {
  for (const rg of [false, true]) for (const fd of [false, true]) {
    const state = evaluateSrtProbe({ ...facts, selftest: { ...facts.selftest!, rg, fd } });
    assert.equal(state.available, true);
    assert.equal(state.operations!.includes('grep'), rg);
    assert.equal(state.operations!.includes('find'), fd);
    assert.equal(state.operations!.includes('ls'), true);
  }
  const { rg, fd, ...legacySelftest } = facts.selftest!;
  const legacy = evaluateSrtProbe({ ...facts, selftest: legacySelftest });
  assert.equal(legacy.operations!.includes('grep'), false);
  assert.equal(legacy.operations!.includes('find'), false);
});
