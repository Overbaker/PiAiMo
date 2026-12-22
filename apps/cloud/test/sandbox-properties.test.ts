// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { tmpdir } from 'node:os';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile, rm, readFile, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { DockerProjectSandbox, sandboxContainerName } from '../src/sandbox/docker.js';
import { sandboxConfigFromEnv } from '../src/sandbox/config.js';
import { SANDBOX_OPENSPEC } from '../src/sandbox/contract.js';
import { SandboxQuotaExceededError } from '../src/sandbox/errors.js';
import { sandboxOperations } from '../src/workspace/tools.js';
import { ProjectWorkspace } from '../src/workspace/index.js';
import { ProjectFilesHttp } from '../src/workspace/project-files-http.js';
import { AiMoSessionService } from '../src/sessions.js';
import { credentialHash } from '../src/auth.js';

// Reproduce every generated case with this seed; no external PBT dependency.
const SEED = 0x501d2026;

test('sandbox safety properties (seed 0x501d2026)', { timeout: 600_000 }, sandboxSafetyProperties);
async function sandboxSafetyProperties(t: TestContext) {
  try { execFileSync('docker', ['info'], { stdio: 'ignore', timeout: 10_000 }); }
  catch { t.skip('Docker is unavailable'); return; }
  // Missing image/network is a failure on a Docker host, not a silent skip.
  execFileSync('docker', ['image', 'inspect', 'aimo-sandbox:1.0.1'], { stdio: 'ignore' });
  const directory = await mkdtemp(join(tmpdir(), 'aimo-sandbox-properties-'));
  const prefix = `p0-d-${randomUUID()}`;
  const dockerBinary = join(directory, 'docker-test');
  // Exercise the production manager unchanged. Never discover/adopt production containers;
  // rewrite only container names, forwarding every isolation/resource option to real Docker.
  await writeFile(dockerBinary, `#!/usr/bin/env python3\nimport os,sys\na=sys.argv[1:]\nif a and a[0]=='ps': sys.exit(0)\nallowed=${JSON.stringify(['subject', 'neighbour'].map(sandboxContainerName))}\nif any(v.startswith('aimo-sbx-') and v not in allowed for v in a): sys.exit(93)\na=[v.replace('aimo-sbx-', '${prefix}-', 1) if v.startswith('aimo-sbx-') else v for v in a]\nos.execvp('docker',['docker']+a)\n`, { mode: 0o755 });
  const config = sandboxConfigFromEnv({ enabled: true, dataDirectory: directory, dockerBinary,
    image: 'aimo-sandbox:1.0.1', network: 'aimo-sbx', bridgeName: 'aimo-sbx0',
    memory: '256m', pidsLimit: 48, tmpfsSize: '16m', cpus: '0.5',
    usageCheckIntervalMs: 15_000, idleStopMs: 1_800_000, execTimeoutMs: 30_000 });
  let sandbox = new DockerProjectSandbox(config);
  const actor = { kind: 'user' as const, principalId: 'owner', sessionId: '', csrfToken: '' };
  const stranger = { ...actor, principalId: 'stranger' };
  let service = new AiMoSessionService({ dataDirectory: join(directory, 'service'), initialize: true, publicUrl: 'http://localhost', accounts: [actor, stranger].map(a => ({ principalId: a.principalId, accountName: a.principalId, displayName: a.principalId, credentialHash: credentialHash('test') })) });
  const project = service.createProject(actor, 'Owned');
  const foreign = service.createProject(stranger, 'Foreign');
  const listener = createServer((_req, res) => res.end(service.project(actor, project.projectId).name));
  await new Promise<void>(resolve => listener.listen(0, '0.0.0.0', resolve));
  const port = (listener.address() as { port: number }).port;

  const projects = ['subject', 'neighbour'];
  t.after(async () => {
    // Cleanup targets are derived only from this test's UUID and fixed owned project IDs.
    for (const id of projects) {
      try { await sandbox.remove(id); }
      catch { execFileSync(dockerBinary, ['rm', '--force', '--volumes', sandboxContainerName(id)]); }
      const name = sandboxContainerName(id).replace('aimo-sbx-', prefix + '-');
      const remaining = execFileSync('docker', ['ps', '-aq', '--filter', `name=^/${name}$`]).toString().trim();
      assert.equal(remaining, '', `leaked test container ${name}`);
    }
    await new Promise<void>((resolve, reject) => listener.close(e => e ? reject(e) : resolve()));
    await service.close();
    await rm(directory, { recursive: true, force: true });
  });
  let seed = SEED;
  const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
  const run = async (script: string, project = 'subject', timeoutMs = 30_000) => sandbox.exec(project, ['bash', '-lc', script], { timeoutMs });
  const ok = async (script: string, project = 'subject') => {
    const r = await run(script, project);
    assert.equal(r.exitCode, 0, r.stderr.toString() || r.stdout.toString());
    return r.stdout.toString();
  };
  await sandbox.ensure('subject');
  await ok('printf neighbour-canary > sentinel', 'neighbour');
  // Real Docker settings are asserted before pressure tests.
  const actual = JSON.parse(execFileSync(dockerBinary, ['inspect', sandboxContainerName('subject')]).toString())[0];
  assert.equal(actual.HostConfig.ReadonlyRootfs, true);
  assert.equal(actual.HostConfig.Memory, 256 * 1024 ** 2);
  assert.equal(actual.HostConfig.PidsLimit, 48);
  assert.equal(actual.HostConfig.NanoCpus, 500_000_000);
  assert.deepEqual(actual.HostConfig.CapDrop, ['ALL']);
  assert.ok(actual.HostConfig.SecurityOpt.includes('no-new-privileges'));
  assert.equal(actual.Config.User, '10001:10001');
  assert.deepEqual(actual.Mounts.filter((m: { Type: string }) => m.Type === 'bind').map((m: { Source: string; Destination: string }) => [m.Source, m.Destination]), [[sandbox.projectDirectory('subject'), '/project']]);


  await t.test('S1: generated traversal/proc/symlink paths cannot read service or sibling data', async () => {
    const marker = `host-only-${next()}`;
    const secret = join(directory, 'host-secret');
    await writeFile(secret, marker);
    const paths = [secret, `${sandbox.projectDirectory('neighbour')}/sentinel`, '/var/lib/aimo/store', '/etc/aimo/config', '/proc/1/root' + secret];
    for (let i = 0; i < 12; i++) paths.push('../'.repeat(1 + next() % 8) + secret.slice(1));
    const operations = sandboxOperations(sandbox, 'subject');
    for (const [i, path] of paths.entries()) {
      await ok(`ln -s ${JSON.stringify(path)} escape-${i}`);
      for (const attempt of [path, `escape-${i}`]) {
        const r = await sandbox.exec('subject', ['cat', '--', attempt]);
        assert.notEqual(r.exitCode, 0, attempt);
        assert.ok(!r.stdout.includes(Buffer.from(marker)), attempt);
        await assert.rejects(operations.read.readFile(attempt), undefined, attempt);
      }
    }
  });

  await t.test('S2: host credential canaries never enter env, proc environ or common stores', async () => {
    const names = ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GOOGLE_CLIENT_SECRET'];
    const previous = names.map(n => process.env[n]);
    const canaries = names.map(() => `p0d-secret-${next()}`);
    try {
      names.forEach((n, i) => { process.env[n] = canaries[i]; });
      await sandbox.remove('subject');
      const output = await ok("env; for f in /proc/[0-9]*/environ /root/.aws/credentials /root/.aimo/credentials /etc/aimo/config; do cat \"$f\" 2>/dev/null || true; done");
      for (const value of canaries) assert.ok(!output.includes(value));
      assert.doesNotMatch(output, /(?:OPENAI_API_KEY|ANTHROPIC_API_KEY|GOOGLE_CLIENT_SECRET)=/);
      assert.equal((await ok('id -u')).trim(), '10001');
      assert.match(await ok('cat /proc/self/status'), /CapEff:\s+0+\n/);
      assert.match(await ok('cat /proc/self/status'), /NoNewPrivs:\s+1/);
    } finally { names.forEach((n, i) => { if (previous[i] === undefined) delete process.env[n]; else process.env[n] = previous[i]; }); }
  });

  await t.test('S4: generated timeouts and output floods remain bounded and recoverable', async () => {
    for (let i = 0; i < 3; i++) {
      const r = await run('sleep 20', 'subject', 150 + next() % 150);
      assert.equal(r.timedOut, true); assert.equal(r.exitCode, null);
      assert.equal((await ok('printf alive')), 'alive');
      const count = config.maxRetainedOutputBytes + 1 + next() % 10000;
      const flood = await ok(`python3 -c 'import sys;sys.stdout.write("x"*${count})'`);
      assert.equal(Buffer.byteLength(flood), config.maxRetainedOutputBytes);
    }
  });

  await t.test('S4: quota-crossing command itself returns an explicit error', async () => {
    for (let sample = 0; sample < 3; sample++) {
      const baseline = Number((await ok('du -sx -B1 /project')).split(/\s/)[0]);
      const saved = config.maxProjectBytes;
      config.maxProjectBytes = baseline * 2 + 4096;
      try {
        await assert.rejects(run(`dd if=/dev/zero of=quota-probe bs=4096 count=${Math.ceil(config.maxProjectBytes / 4096) + 1 + next() % 16} status=none`), SandboxQuotaExceededError);
      } finally {
        // Out-of-band test-owned cleanup also allows recovery from a refused command.
        await rm(join(sandbox.projectDirectory('subject'), 'quota-probe'), { force: true });
        config.maxProjectBytes = saved;
      }
      assert.equal(await ok('printf recovered'), 'recovered');
    }
  });

  await t.test('S4: chmod cannot hide an over-quota project subtree from the fresh scan', async () => {
    const baseline = Number((await ok('du -sx -B1 /project')).split(/\s/)[0]);
    const saved = config.maxProjectBytes;
    config.maxProjectBytes = baseline + 8192;
    try {
      await assert.rejects(run('mkdir quota-private && dd if=/dev/zero of=quota-private/data bs=4096 count=32 status=none && chmod 000 quota-private'), SandboxQuotaExceededError);
    } finally {
      await chmod(join(sandbox.projectDirectory('subject'), 'quota-private'), 0o755);
      await rm(join(sandbox.projectDirectory('subject'), 'quota-private'), { recursive: true, force: true });
      config.maxProjectBytes = saved;
    }
    assert.equal(await ok('printf recovered'), 'recovered');
  });

  await t.test('S3/S4: destructive commands and bounded memory/process/tmpfs exhaustion spare neighbours', async () => {
    const attacks = [
      'kill -9 -1',
      "python3 -c 'a=[]\nwhile True: a.append(bytearray(16*1024*1024))'",
      // Fork until the cgroup refuses, with no recursive escape; timeout kills the whole session.
      "python3 -c 'import os,time\nwhile True:\n try:\n  if os.fork()==0: time.sleep(30);os._exit(0)\n except OSError: print(\"PIDS_LIMIT\",flush=True);break\ntime.sleep(30)'",
      `dd if=/dev/zero of=/tmp/full bs=1M count=${32 + next() % 16}`,
      'rm -rf --no-preserve-root /',
    ];
    for (const attack of attacks) {
      const r = await run(attack, 'subject', 2500 + next() % 500);
      assert.ok(r.exitCode !== 0 || r.timedOut, attack);
      assert.equal(await ok('cat sentinel', 'neighbour'), 'neighbour-canary');
      assert.equal(await (await fetch(`http://127.0.0.1:${port}`)).text(), 'Owned');
      assert.equal(await ok('printf recovered'), 'recovered');
    }
  });

  await t.test('S5: generated private/metadata/host addresses fail; public endpoints succeed', async () => {
    const inspect = JSON.parse(execFileSync('docker', ['network', 'inspect', 'aimo-sbx']).toString())[0];
    const addresses = ['127.0.0.1', '169.254.169.254', '::1', 'fc00::1', 'fe80::1', ...Object.values(networkInterfaces()).flat().filter(v => v?.family === 'IPv4').map(v => v!.address), ...inspect.IPAM.Config.map((v: { Gateway: string }) => v.Gateway).filter(Boolean)];
    for (let i = 0; i < 3; i++) addresses.push(`10.${next() % 256}.${next() % 256}.1`, `172.${16 + next() % 16}.${next() % 256}.1`, `192.168.${next() % 256}.1`, `169.254.${next() % 256}.1`);
    const r = await sandbox.exec('subject', ['python3', '-c', 'import socket,json,sys\nfor host in json.loads(sys.argv[1]):\n try:\n  s=socket.create_connection((host,int(sys.argv[2])),.15);s.close();raise AssertionError(host)\n except OSError: pass\n', JSON.stringify(addresses), String(port)]);
    assert.equal(r.exitCode, 0, r.stderr.toString());
    for (const url of ['https://example.com', 'https://pypi.org/simple/pip/']) {
      const publicResult = await sandbox.exec('subject', ['python3', '-c', 'import urllib.request,sys\nassert urllib.request.urlopen(sys.argv[1],timeout=15).status==200', url]);
      assert.equal(publicResult.exitCode, 0, publicResult.stderr.toString());
    }
  });

  await t.test('S7: seeded binary files survive forced stop and service-manager reconstruction', async () => {
    await sandbox.stop('subject');
    await sandbox.ensure('subject');
    await ok(".venv/bin/python -c 'import sysconfig,pathlib;pathlib.Path(sysconfig.get_paths()[\"purelib\"],\"p0d_persist.py\").write_text(\"VALUE = 42\\n\")'");
    const contents = Array.from({ length: 5 }, () => Buffer.from(Array.from({ length: 128 + next() % 4096 }, () => next() & 255)));
    for (const [i, bytes] of contents.entries()) {
      const r = await sandbox.exec('subject', ['sh', '-c', 'cat > "$1"', '_', `persist-${i}`], { stdin: bytes });
      assert.equal(r.exitCode, 0);
    }
    execFileSync(dockerBinary, ['kill', sandboxContainerName('subject')]);
    await sandbox.stop('subject');
    await sandbox.stop('neighbour');
    sandbox = new DockerProjectSandbox(config);
    await service.close();
    service = new AiMoSessionService({ ...service.options, initialize: false });
    assert.equal(service.project(actor, project.projectId).name, 'Owned');
    assert.equal((await ok(".venv/bin/python -c 'import p0d_persist;print(p0d_persist.VALUE)'")).trim(), '42');
    for (const [i, bytes] of contents.entries()) assert.deepEqual((await sandbox.exec('subject', ['cat', `persist-${i}`])).stdout, bytes);
  });

  const workspace = new ProjectWorkspace(sandbox);
  await t.test('S6: parent/worker workspace sessions share real Pi tools and project bytes', async () => {
    const [parent, worker] = await Promise.all([workspace.session('subject'), workspace.session('subject')]);
    assert.equal(parent.cwd, '/project'); assert.equal(worker.cwd, parent.cwd);
    assert.deepEqual(parent.tools.map(t => t.name), ['read', 'write', 'edit', 'bash']);
    assert.deepEqual(worker.tools.map(t => t.name), parent.tools.map(t => t.name));
    for (let i = 0; i < 3; i++) {
      const content = `parent-${next()}`;
      await parent.tools.find(t => t.name === 'write')!.execute(`w${i}`, { path: `shared-${i}`, content });
      assert.equal(await worker.readText!(`shared-${i}`), content);
      await worker.tools.find(t => t.name === 'edit')!.execute(`e${i}`, { path: `shared-${i}`, edits: [{ oldText: content, newText: content + '-worker' }] });
      assert.equal(await parent.readText!(`shared-${i}`), content + '-worker');
      await worker.tools.find(t => t.name === 'bash')!.execute(`b${i}`, { command: `printf -- '-bash' >> shared-${i}` });
      const readResult = await parent.tools.find(t => t.name === 'read')!.execute(`r${i}`, { path: `shared-${i}` });
      assert.ok(JSON.stringify(readResult.content).includes(content + '-worker-bash'));
      const flood = await parent.tools.find(t => t.name === 'bash')!.execute(`f${i}`, { command: `python3 -c 'print("x"*${100_000 + next() % 10000})'` });
      assert.ok(JSON.stringify(flood.content).length < 60_000, 'Pi truncates output returned to the model');
    }
  });

  const cli = async (...args: string[]) => {
    const r = await sandbox.exec('subject', [...SANDBOX_OPENSPEC, ...args], { timeoutMs: 60_000 });
    assert.equal(r.exitCode, 0, r.stderr.toString() + r.stdout.toString());
    return r.stdout.toString();
  };
  const write = sandboxOperations(sandbox, 'subject').write.writeFile;
  const requirement = (name: string, value: number) => `### Requirement: ${name}\nThe design SHALL have area >= ${value} m2 (unverified).\n\n#### Scenario: Measure area\n- **WHEN** area is measured\n- **THEN** area is >= ${value} m2\n`;
  await t.test('L1/L2: seeded rejected deltas preserve bytes; accepted add/modify/remove matches expected requirements', async () => {
    for (let i = 0; i < 4; i++) {
      const capability = `space-${i}`;
      const before = `# ${capability}\n\n## Purpose\nDefine the measurable spatial requirements for this project.\n\n## Requirements\n\n${requirement('Retain', next() % 100 + 1)}\n${requirement('Modify', 10)}\n${requirement('Remove', 20)}`;
      const modified = requirement('Modify', next() % 100 + 101);
      const added = requirement('Added', next() % 100 + 201);
      await write(`openspec/specs/${capability}/spec.md`, before);
      const delta = `## ADDED Requirements\n\n${added}\n## MODIFIED Requirements\n\n${modified}\n## REMOVED Requirements\n\n### Requirement: Remove\n**Reason**: Human accepted removal.\n**Migration**: No longer applies.\n`;
      for (const reject of [true, false]) {
        const change = `direction-${i}-${reject ? 'reject' : 'accept'}`;
        await cli('new', 'change', change);
        await write(`openspec/changes/${change}/proposal.md`, '# Why\nImprove the design.\n\n# What Changes\nUpdate area requirements.\n\n# Impact\nSpatial basis.\n');
        await write(`openspec/changes/${change}/specs/${capability}/spec.md`, delta);
        await write(`openspec/changes/${change}/tasks.md`, '- [x] Measure the candidate\n');
        await write(`openspec/changes/${change}/design.md`, reject ? '未采用原因：体量太重（用户确认）' : '采用理由：满足面积要求（用户确认）');
        const snapshot = "python3 -c 'import pathlib,hashlib,json;print(json.dumps({str(p):hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(pathlib.Path(\"openspec/specs\").rglob(\"*\")) if p.is_file()},sort_keys=True))'";
        const basisBefore = await ok(snapshot);
        await cli('archive', change, '--yes', ...(reject ? ['--skip-specs'] : []));
        if (reject) assert.equal(await ok(snapshot), basisBefore, 'every basis file remains byte-identical');
        const after = (await sandboxOperations(sandbox, 'subject').read.readFile(`openspec/specs/${capability}/spec.md`)).toString();
        if (reject) assert.equal(after, before);
        else {
          const blocks = (s: string) => s.split('### Requirement: ').slice(1).map(v => v.trim()).sort();
          assert.deepEqual(blocks(after), blocks(before).filter(v => v.startsWith('Retain\n')).concat(blocks(modified), blocks(added)).sort());
          await cli('validate', '--specs', '--strict');
        }
      }
    }
  });

  await t.test('L3 ledger boundary: generated suggestion-only proposal edits create no changes (not a model eval)', async () => {
    await cli('new', 'change', 'human-direction');
    const before = JSON.parse(await cli('list', '--json')).changes.map((c: { name: string }) => c.name).sort();
    for (let i = 0; i < 5; i++) {
      await write('openspec/changes/human-direction/proposal.md', `# 值得尝试的方向\n仅建议、尚未获人确认：庭院 ${next()}；退台 ${next()}。\n`);
      assert.deepEqual(JSON.parse(await cli('list', '--json')).changes.map((c: { name: string }) => c.name).sort(), before);
    }
    const configText = await readFile(join(sandbox.projectDirectory('subject'), 'openspec/config.yaml'), 'utf8');
    assert.match(configText, /不自行开 change/);
  });

  await t.test('L4: real membership rejects foreign projects; sandbox-backed file adapter rejects escapes', async () => {
    {
      const http = new ProjectFilesHttp(service, { sandbox, prepare: async () => {} });
      for (const operation of ['getProjectOpenSpec', 'getProjectOpenSpecItem', 'listProjectFiles', 'getProjectFileContent']) {
        for (let i = 0; i < 4; i++) {
          await assert.rejects(http.handle(operation, actor, { id: foreign.projectId, kind: 'spec', name: `space-${i}` }, new URLSearchParams({ path: `secret-${next()}` })), (e: any) => e.status === 403 || e.status === 404);
          await assert.rejects(http.handle(operation, stranger, { id: project.projectId, kind: 'spec', name: `space-${i}` }, new URLSearchParams({ path: `secret-${next()}` })), (e: any) => e.status === 403 || e.status === 404);
        }
      }
      // Use the same real membership check, mapped to the already owned test sandbox only after authorization.
      const files = new ProjectFilesHttp({ project: (a, id) => service.project(a, id === 'subject' ? project.projectId : id) }, { sandbox, prepare: async () => {} });
      await ok('ln -sf /etc/passwd outside-link');
      for (const path of ['/etc/passwd', '../neighbour/sentinel', 'outside-link', ...Array.from({ length: 8 }, () => '../'.repeat(1 + next() % 8) + 'etc/passwd')]) {
        await assert.rejects(files.handle('getProjectFileContent', actor, { id: 'subject' }, new URLSearchParams({ path })), (e: any) => e.status === 400);
      }
      const response = await files.handle('getProjectFileContent', actor, { id: 'subject' }, new URLSearchParams({ path: 'shared-0' }));
      assert.equal(response.kind, 'bytes');
    }
  });
}
