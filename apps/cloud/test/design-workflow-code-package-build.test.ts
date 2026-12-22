// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Actor } from '../src/auth.js';
import { Auth } from '../src/auth.js';
import { Artifacts } from '../src/artifacts.js';
import { bytesHash, CloudError, Store } from '../src/store.js';
import { DesignModules } from '../src/design-workflows/modules.js';
import { CodePackageBuilds, type CSharpBuildProfile } from '../src/design-workflows/code-package-build.js';
import type { ModuleManifest } from '../src/design-workflows/model.js';

const actor: Actor = { kind: 'user', principalId: 'owner', sessionId: 'session', csrfToken: 'csrf' };
const denied = (code: string) => (error: unknown) => error instanceof CloudError && error.error.code === code;
const dotnet = process.env.PATH!.split(delimiter).map(directory => join(directory, 'dotnet')).find(existsSync);
// This is an integration test: without provisioned .NET it is explicitly skipped, never mocked as passed.
let sdk: RegExpMatchArray | null | undefined;
try {
  sdk = dotnet ? execFileSync(dotnet, ['--list-sdks'], { encoding: 'utf8' }).split('\n').find(line => /^8\.0\./.test(line))?.match(/^(\S+) \[(.+)\]$/) : undefined;
} catch {
  sdk = undefined;
}
const supported = !!sdk;
function profile(): CSharpBuildProfile {
  assert.ok(dotnet && sdk, 'A provisioned .NET 8 SDK is required');
  const root = join(sdk[2]!, '..'), runtimeVersion = readdirSync(join(root, 'packs/Microsoft.NETCore.App.Ref')).filter(value => value.startsWith('8.0.')).sort().at(-1)!;
  const compiler = join(sdk[2]!, sdk[1]!, 'Roslyn/bincore/csc.dll');
  const pinned = (path: string) => ({ path, contentHash: bytesHash(readFileSync(path)) });
  const referenceRoot = join(root, 'packs/Microsoft.NETCore.App.Ref', runtimeVersion, 'ref/net8.0');
  return { id: 'test-provisioned-net8', dotnet: pinned(dotnet), compiler: pinned(compiler), compilerVersion: execFileSync(dotnet, [compiler, '-version'], { encoding: 'utf8' }).trim(), compilerRuntimeVersion: runtimeVersion, targetFramework: 'net8.0', environment: { runtime: 'dotnet', runtimeVersion, plugins: [] }, references: readdirSync(referenceRoot).filter(value => value.endsWith('.dll')).sort().map(file => ({ ...pinned(join(referenceRoot, file)), name: file.slice(0, -4), version: '8.0.0.0', role: 'framework' as const })) };
}
function setup(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-build-test-')), store = new Store(directory, true);
  const auth = new Auth(store, [{ principalId: 'owner', accountName: 'owner', displayName: 'Owner', projectIds: ['project'], google: { subject: 'test' } }]);
  const artifacts = new Artifacts(store, auth, 'http://localhost', () => {});
  const modules = new DesignModules(store, (user, project) => auth.authorize(user, project), artifacts), configured = profile();
  const builds = new CodePackageBuilds(modules, artifacts, configured);
  const create = (sources: Record<string, string>, environment = configured.environment) => {
    const manifest: ModuleManifest = { kind: 'code_package', title: 'Test package', entry: Object.keys(sources)[0]!, files: Object.entries(sources).map(([path, source]) => ({ path, artifactRef: artifacts.createCode('project', 'source', path.split('/').at(-1)!, source) })), environment, ports: [], effects: 'read_only' };
    const result = modules.create(actor, 'project', manifest);
    return { ref: { moduleId: result.module.moduleId, version: 1 }, manifest, version: result.version };
  };
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  return { directory, store, auth, artifacts, modules, configured, builds, create };
}

test('real Roslyn compiles distinct cross-file syntax trees and records immutable source/compiler/reference evidence', { skip: !supported }, async t => {
  const f = setup(t), source = f.create({ 'Main.cs': 'using Helpers; namespace Entry { public class Main { public int Value => new Panel().Width; } }', 'Helpers/Panel.cs': 'using System; namespace Helpers { public class Panel { public int Width => Math.Abs(-42); } }' });
  const result = await f.builds.build(actor, source.ref);
  assert.equal(result.report.status, 'compiled', result.report.diagnostics);
  assert.equal(result.report.exitCode, 0);
  assert.equal(result.assembly!.subarray(0, 2).toString(), 'MZ');
  assert.equal(result.report.assembly!.contentHash, bytesHash(result.assembly!));
  assert.deepEqual(result.report.sources.map(file => file.path), ['Main.cs', 'Helpers/Panel.cs']);
  assert.equal(result.report.moduleContentHash, source.version.contentHash);
  assert.equal(result.report.references.length, f.configured.references.length);
  assert.equal(result.report.compiler.version, f.configured.compilerVersion);
  assert.equal(result.report.executionVerified, false);
  assert.deepEqual(new CodePackageBuilds(f.modules, f.artifacts, f.configured).read(actor, result.report.buildId), result.report);
  assert.equal(f.modules.availability(actor, source.ref).runnable, false);
  assert.equal(f.store.all('execution').length, 0);
  const again = await f.builds.build(actor, source.ref);
  assert.equal(again.report.assembly!.contentHash, result.report.assembly!.contentHash);
  t.diagnostic(JSON.stringify({ status: result.report.status, compiler: result.report.compiler, sources: result.report.sources, referenceCount: result.report.references.length, referenceSetHash: result.report.referenceSetHash, assembly: result.report.assembly }));
});

test('real compiler missing dependency failure is terminal evidence and has no emitted assembly', { skip: !supported }, async t => {
  const f = setup(t), source = f.create({ 'Main.cs': 'using MissingLibrary; public class Main { public Panel Value; }', 'Helper.cs': 'public class Helper {}' });
  const result = await f.builds.build(actor, source.ref);
  assert.equal(result.report.status, 'failed'); assert.equal(result.report.failure, 'compiler_diagnostics');
  assert.equal(result.report.exitCode, 1); assert.match(result.report.diagnostics, /CS0246/);
  assert.equal(result.assembly, undefined); assert.equal(result.report.assembly, undefined);
  assert.equal(f.builds.read(actor, result.report.buildId).status, 'failed');
  t.diagnostic(result.report.diagnostics);
});

test('exact provisioned assembly dependencies resolve without restore and missing or wrong versions reject before compilation', { skip: !supported }, async t => {
  const f = setup(t);
  const dependency = await f.builds.build(actor, f.create({ 'Panel.cs': 'namespace PanelLibrary { public class Panel { public int Width => 42; } }' }).ref);
  assert.equal(dependency.report.status, 'compiled');
  const dependencyPath = join(f.directory, 'PanelLibrary.dll'); writeFileSync(dependencyPath, dependency.assembly!);
  const required = { name: 'package', version: '0.0.0.0' }, environment = { ...f.configured.environment, plugins: [required] };
  const source = f.create({ 'Main.cs': 'using PanelLibrary; public class Main { public int Value => new Panel().Width; }', 'Other.cs': 'public class Other {}' }, environment);
  await assert.rejects(f.builds.build(actor, source.ref), denied('build_dependency_unavailable'));
  const configured = { ...f.configured, environment, references: [...f.configured.references, { ...required, role: 'dependency' as const, path: dependencyPath, contentHash: bytesHash(dependency.assembly!) }] };
  const result = await new CodePackageBuilds(f.modules, f.artifacts, configured).build(actor, source.ref);
  assert.equal(result.report.status, 'compiled', result.report.diagnostics);
  assert.ok(result.report.references.some(reference => reference.name === 'package' && reference.contentHash === bytesHash(dependency.assembly!)));
  const undeclared = f.create({ 'Main.cs': 'using PanelLibrary; public class Main { public Panel Value; }' });
  const rejected = await new CodePackageBuilds(f.modules, f.artifacts, configured).build(actor, undeclared.ref);
  assert.equal(rejected.report.status, 'failed');
  assert.match(rejected.report.diagnostics, /CS0246/);
  assert.ok(!rejected.report.references.some(reference => reference.name === 'package'));
  const bad = { ...configured, references: configured.references.map(reference => reference.name === 'package' ? { ...reference, version: '2' } : reference) };
  await assert.rejects(new CodePackageBuilds(f.modules, f.artifacts, bad).build(actor, source.ref), denied('build_dependency_unavailable'));
});

test('runtime mismatch, tampered references and unsupported project files cannot launch a package build', { skip: !supported }, async t => {
  const f = setup(t), source = f.create({ 'Main.cs': 'public class Main {}' }, { ...f.configured.environment, runtimeVersion: 'wrong' });
  await assert.rejects(f.builds.build(actor, source.ref), denied('build_environment_mismatch'));
  const valid = f.create({ 'Main.cs': 'public class Main {}' });
  const changed = { ...f.configured, compiler: { ...f.configured.compiler, contentHash: 'sha256:' + '0'.repeat(64) } };
  await assert.rejects(new CodePackageBuilds(f.modules, f.artifacts, changed).build(actor, valid.ref), denied('build_reference_changed'));
  await assert.rejects(new CodePackageBuilds(f.modules, f.artifacts, { ...f.configured, compilerVersion: 'wrong' }).build(actor, valid.ref), denied('build_compiler_mismatch'));
  await assert.rejects(f.builds.build(actor, f.create({ 'Project.csproj': '<Project />' }).ref), denied('build_language_unsupported'));
  assert.equal(f.store.all('design_code_package_build').length, 0);
});

test('source tampering and revoked authorization block build and stored evidence reads', { skip: !supported }, async t => {
  const f = setup(t), source = f.create({ 'Main.cs': 'public class Main {}' });
  const result = await f.builds.build(actor, source.ref);
  writeFileSync(f.artifacts.path(source.manifest.files[0]!.artifactRef), 'corrupt');
  await assert.rejects(f.builds.build(actor, source.ref), denied('module_source_changed'));
  f.auth.accounts[0]!.projectIds = [];
  assert.throws(() => f.builds.read(actor, result.report.buildId), denied('project_forbidden'));
  await assert.rejects(f.builds.build(actor, source.ref), denied('project_forbidden'));
});


test('concurrent builds are bounded and authorization revoked during compiler work never releases a result', { skip: !supported }, async t => {
  const f = setup(t), source = f.create({ 'Main.cs': 'public class Main {}' });
  const compiling = f.builds.build(actor, source.ref);
  await assert.rejects(f.builds.build(actor, source.ref), denied('build_busy'));
  f.auth.accounts[0]!.projectIds = [];
  await assert.rejects(compiling, denied('project_forbidden'));
  assert.equal(f.store.all('design_code_package_build').length, 0);
  f.auth.accounts[0]!.projectIds = ['project'];
  assert.equal((await f.builds.build(actor, source.ref)).report.status, 'compiled');
});
