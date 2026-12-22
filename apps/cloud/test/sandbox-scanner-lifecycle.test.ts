// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DockerProjectSandbox, sandboxProjectKey } from '../src/sandbox/docker.js';
import { sandboxConfigFromEnv } from '../src/sandbox/config.js';

const scannerLabel = 'org.aimo.sandbox.scanner';
const scopeLabel = 'org.aimo.sandbox.scanner.scope';
const image = 'aimo-sandbox:1.0.1';
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8', timeout: 10000 }).trim();

for (const cancel of [false, true]) test(`slow quota scanner is removed after ${cancel ? 'cancellation' : 'CLI timeout'}`, async t => {
  try { docker('info'); } catch { t.skip('Docker unavailable'); return; }
  const dir = await mkdtemp(join(tmpdir(), 'scanner-lifecycle-'));
  await mkdir(join(dir, 'projects', 'subject'), { recursive: true });
  const tag = `aimo.test.scanner=${randomUUID()}`;
  const sandbox = new DockerProjectSandbox(sandboxConfigFromEnv({ enabled: false, dataDirectory: dir, image }));
  const internal = sandbox as any; internal.config.enabled = true;
  const state = internal.state('subject'); state.usageBytes = 1; state.usageCheckedAt = Date.now();
  const actualDocker = internal.docker.bind(internal);
  const abort = new AbortController();
  const names: string[] = [];
  internal.ensure = async () => {};
  internal.execOnce = async () => ({ containerGone: false, result: { exitCode: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), timedOut: false } });
  internal.docker = (args: string[], timeout: number, signal?: AbortSignal) => {
    if (args[0] === 'exec') return Promise.resolve({ code: 1, stdout: '1\t/project\n', stderr: 'Permission denied' });
    if (args[0] === 'run') {
      const at = args.indexOf('--entrypoint');
      const name = args[args.indexOf('--name') + 1]; if (args.includes('--name')) names.push(name!);
      // Keep production naming/labels/permissions, substituting only a slow command and test-owned label.
      const slow = [...args.slice(0, at), '--label', tag, '--entrypoint', '/bin/sleep', image, '30'];
      if (cancel) setTimeout(() => abort.abort(), 800);
      return actualDocker(slow, cancel ? 2500 : 800, signal);
    }
    return actualDocker(args, timeout, signal);
  };
  try {
    await assert.rejects(sandbox.exec('subject', ['true'], { signal: abort.signal }), { code: 'quota_measurement_failed' });
    assert.equal(docker('ps', '-aq', '--filter', `label=${tag}`), '', 'killing the CLI must not leave its scanner container alive');
    assert.equal(names.length, 1);
    assert.match(names[0]!, /^aimo-scan-/);
  } finally {
    internal.clearIdle(state);
    const ids = docker('ps', '-aq', '--filter', `label=${tag}`).split(/\s+/).filter(Boolean);
    if (ids.length) docker('rm', '-f', ...ids);
    await rm(dir, { recursive: true, force: true });
  }
});

test('startup removes only scanners labelled for its data directory', async t => {
  try { docker('info'); } catch { t.skip('Docker unavailable'); return; }
  const dir = await mkdtemp(join(tmpdir(), 'scanner-startup-'));
  const scope = sandboxProjectKey(dir), suffix = randomUUID().replaceAll('-', '').slice(0, 24);
  const owned = `aimo-scan-${scope}-${suffix}`, other = `aimo-scan-${sandboxProjectKey(dir + '-other')}-${suffix}`;
  const wrapper = join(dir, 'docker-test');
  // Never adopt or stop production project sandboxes from this test manager.
  await writeFile(wrapper, `#!/usr/bin/env python3\nimport os,sys\na=sys.argv[1:]\nif a and a[0]=='ps' and 'label=org.aimo.sandbox=1' in a: sys.exit(0)\nos.execvp('docker',['docker']+a)\n`, { mode: 0o755 });
  try {
    for (const [name, owner] of [[owned, scope], [other, sandboxProjectKey(dir + '-other')]]) docker('run', '-d', '--name', name!, '--network', 'none', '--read-only', '--label', `${scannerLabel}=1`, '--label', `${scopeLabel}=${owner}`, '--entrypoint', '/bin/sleep', image, '30');
    const sandbox = new DockerProjectSandbox(sandboxConfigFromEnv({ enabled: true, dataDirectory: dir, dockerBinary: wrapper, image }));
    await (sandbox as any).scannerCleanup;
    assert.equal(docker('ps', '-aq', '--filter', `name=^/${owned}$`), '');
    assert.notEqual(docker('ps', '-aq', '--filter', `name=^/${other}$`), '');
  } finally {
    const remaining = [owned, other].filter(name => docker('ps', '-aq', '--filter', `name=^/${name}$`));
    if (remaining.length) docker('rm', '-f', ...remaining);
    await rm(dir, { recursive: true, force: true });
  }
});
