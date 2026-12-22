// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import { credentialHash } from '../src/auth.js';
import { Artifacts } from '../src/artifacts.js';
import { AiMoSessionService } from '../src/sessions.js';
import { CloudHttp } from '../src/http.js';
import { bytesHash } from '../src/store.js';
import { DesignModules } from '../src/design-workflows/modules.js';
import { CodePackageBuildHttp, readCSharpBuildProfile } from '../src/design-workflows/code-package-build-http.js';
import type { CSharpBuildProfile } from '../src/design-workflows/code-package-build.js';
import { assertContract } from '@aimo/contracts';

const dotnet = process.env.PATH!.split(delimiter).map(directory => join(directory, 'dotnet')).find(existsSync);
let sdk: RegExpMatchArray | null | undefined;
try {
  sdk = dotnet ? execFileSync(dotnet, ['--list-sdks'], { encoding: 'utf8' }).split('\n').find(line => /^8\.0\./.test(line))?.match(/^(\S+) \[(.+)\]$/) : undefined;
} catch {
  sdk = undefined;
}
function profile(): CSharpBuildProfile {
  assert.ok(dotnet && sdk);
  const root = join(sdk[2]!, '..'), runtimeVersion = readdirSync(join(root, 'packs/Microsoft.NETCore.App.Ref')).filter(value => value.startsWith('8.0.')).sort().at(-1)!;
  const compiler = join(sdk[2]!, sdk[1]!, 'Roslyn/bincore/csc.dll');
  const pinned = (path: string) => ({ path, contentHash: bytesHash(readFileSync(path)) });
  const referenceRoot = join(root, 'packs/Microsoft.NETCore.App.Ref', runtimeVersion, 'ref/net8.0');
  return { id: 'http-provisioned-net8', dotnet: pinned(dotnet), compiler: pinned(compiler), compilerVersion: execFileSync(dotnet, [compiler, '-version'], { encoding: 'utf8' }).trim(), compilerRuntimeVersion: runtimeVersion, targetFramework: 'net8.0', environment: { runtime: 'dotnet', runtimeVersion, plugins: [] }, references: readdirSync(referenceRoot).filter(value => value.endsWith('.dll')).sort().map(file => ({ ...pinned(join(referenceRoot, file)), name: file.slice(0, -4), version: '8.0.0.0', role: 'framework' })) };
}
async function fixture(t: TestContext, configured?: CSharpBuildProfile) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-build-http-'));
  const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:3000', accounts: ['owner', 'outsider'].map(name => ({ principalId: name, accountName: name, displayName: name, credentialHash: credentialHash('test-only') })), piFactory: { history: () => [], open: async () => { throw Error('Compilation must not invoke a model.'); } } });
  const http = new CloudHttp(service, { publicUrl: 'http://127.0.0.1:3000', designWorkflows: true, codePackageBuildProfile: configured });
  t.after(async () => { await http.close(); rmSync(directory, { recursive: true, force: true }); });
  const login = service.auth.login('owner', 'test-only'), actor = service.auth.authenticate('aimo_session=' + login.sessionId, undefined);
  const outsider = service.auth.login('outsider', 'test-only'), project = service.createProject(actor, 'Compiler');
  await http.listen(0); const address = http.server.address(); assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  const request = (path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) => fetch(`${base}/api/v1/${path}`, { method, headers: { Cookie: 'aimo_session=' + login.sessionId, Origin: 'http://127.0.0.1:3000', 'X-CSRF-Token': login.session.csrfToken, 'Content-Type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const sourceArtifacts = new Artifacts(service.store, service.auth, base, () => {});
  const create = async (source = 'using Parts; public class Main { public int Value => Panel.Width; }') => {
    const manifest = { kind: 'code_package', title: 'HTTP package', entry: 'Main.cs', files: [{ path: 'Main.cs', artifactRef: sourceArtifacts.createCode(project.projectId, 'source', 'Main.cs', source) }, { path: 'Parts/Panel.cs', artifactRef: sourceArtifacts.createCode(project.projectId, 'source', 'Panel.cs', 'namespace Parts { public class Panel { public const int Width = 42; } }') }], ports: [], environment: configured?.environment ?? { runtime: 'dotnet', runtimeVersion: '8.0.30', plugins: [] }, effects: 'read_only' };
    const response = await request(`projects/${project.projectId}/design-modules`, 'POST', { manifest });
    assert.equal(response.status, 200, await response.clone().text());
    const module = await response.json() as any; return { moduleId: module.module.moduleId, version: 1 };
  };
  return { directory, service, actor, project, base, request, create, outsider };
}

test('unconfigured package build API is unavailable and refuses client compiler controls, unauthenticated and cross-project requests', async t => {
  const f = await fixture(t), ref = await f.create(), path = `design-modules/${ref.moduleId}/versions/1/build`;
  const unavailable = await f.request(path, 'POST', {}); assert.equal(unavailable.status, 503); assert.equal((await unavailable.json() as any).code, 'build_adapter_unavailable');
  for (const body of [{ profileId: 'client' }, { path: '/bin/sh' }, { compiler: { path: '/bin/sh' } }, { flags: ['-analyzer:malicious.dll'] }]) assert.equal((await f.request(path, 'POST', body)).status, 400);
  assert.equal((await f.request(path, 'POST', {}, { 'X-CSRF-Token': '' })).status, 403);
  assert.equal((await f.request(path, 'POST', {}, { Cookie: '' })).status, 401);
  assert.equal((await f.request(path, 'POST', {}, { Cookie: 'aimo_session=' + f.outsider.sessionId, 'X-CSRF-Token': f.outsider.session.csrfToken })).status, 403);
  assert.equal((await f.request(`design-modules/${ref.moduleId}/versions/01/build`, 'POST', {})).status, 400);
  assert.equal(f.service.store.all('design_code_package_build').length, 0);
});

test('operator-configured HTTP path performs real cross-file compilation, serves durable evidence, and preserves compiler failures', { skip: !sdk }, async t => {
  const configured = profile(), f = await fixture(t, configured), ref = await f.create();
  const response = await f.request(`design-modules/${ref.moduleId}/versions/1/build`, 'POST', {});
  assert.equal(response.status, 200, await response.clone().text());
  const report = await response.json() as any; assertContract('DesignCodePackageBuildReport', report);
  assert.equal(report.status, 'compiled'); assert.equal(report.executionVerified, false); assert.equal(report.sources.length, 2); assert.ok(report.assembly.size > 0);
  assert.ok(!JSON.stringify(report).includes(configured.compiler.path)); assert.ok(!JSON.stringify(report).includes(configured.dotnet.path));
  const readPath = `design-code-package-builds/${report.buildId}`;
  assert.deepEqual(await (await f.request(readPath)).json(), report);
  const modules = new DesignModules(f.service.store, (actor, project) => { f.service.project(actor, project); }, f.service.artifacts);
  assert.deepEqual(new CodePackageBuildHttp(modules, f.service.artifacts).read(f.actor, report.buildId), report, 'disabling compiler preserves history');
  assert.equal((await f.request(readPath, 'GET', undefined, { Cookie: 'aimo_session=' + f.outsider.sessionId })).status, 403);
  const availability = await (await f.request(`design-modules/${ref.moduleId}/versions/1/availability`)).json() as any;
  assert.equal(availability.runnable, false);
  const broken = await f.create('using MissingDependency; public class Main { public Absent Value; }');
  const failure = await f.request(`design-modules/${broken.moduleId}/versions/1/build`, 'POST', {});
  assert.equal(failure.status, 200); const failed = await failure.json() as any;
  assert.equal(failed.status, 'failed'); assert.equal(failed.exitCode, 1); assert.match(failed.diagnostics, /CS0246/); assert.equal(failed.assembly, undefined);
  assert.equal(f.service.store.all('execution').length, 0);
});

test('startup profile reader accepts only bounded strict operator JSON and rejects relative paths or shell flag extensions', { skip: !sdk }, t => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-build-config-')); t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'profile.json'), configured = profile();
  writeFileSync(path, JSON.stringify(configured)); assert.deepEqual(readCSharpBuildProfile(path), configured);
  assert.equal(readCSharpBuildProfile(undefined), undefined);
  assert.throws(() => readCSharpBuildProfile('relative.json'), /absolute/);
  writeFileSync(path, JSON.stringify({ ...configured, flags: ['-analyzer:x.dll'] })); assert.throws(() => readCSharpBuildProfile(path));
  writeFileSync(path, '{"id":"one","id":"two"}'); assert.throws(() => readCSharpBuildProfile(path), /Duplicate/);
  writeFileSync(path, ' '.repeat(1024 * 1024 + 1)); assert.throws(() => readCSharpBuildProfile(path), /size limit/);
});
