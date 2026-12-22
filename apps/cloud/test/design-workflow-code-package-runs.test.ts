// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Task 3.4 (software part): a multi-file C# package node is admitted into a WorkflowRun only with its exact compiled
// build and the host's package lane, and is dispatched as an entry plus separate support files, never concatenated.
// No compiler runs here: the build report is a stored fixture record (the real Roslyn path has its own tests).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { DesignCodePackageBuildReport, ExecutionSubmit } from '@aimo/contracts';
import { assertContract } from '@aimo/contracts';
import { actor } from './support/round2.js';
import { id, now } from '../src/store.js';
import { workflowFixture, type WorkflowFixture } from './support/workflow-fixture.js';

async function packageWorkflow(f: WorkflowFixture, options: { build?: 'compiled' | 'failed' | 'none'; environment?: string; use?: 'read' | 'edit' } = {}) {
  const entry = await f.upload('Main.cs', 'var area = Geometry.Area(Width, Depth);', 'code', 'text/plain');
  const helper = await f.upload('Geometry.cs', 'static class Geometry { public static double Area(double w, double d) => w * d; }', 'code', 'text/plain');
  const module = f.runtime.modules.create(actor, f.project.projectId, { kind: 'code_package', title: 'Massing', entry: 'Main.cs', files: [{ path: 'Main.cs', artifactRef: entry }, { path: 'lib/Geometry.cs', artifactRef: helper }], ports: [], environment: { runtime: 'rhino', runtimeVersion: '8', plugins: [] }, effects: 'writes_host' });
  const version = f.runtime.modules.read(actor, { moduleId: module.module.moduleId, version: 1 });
  if ((options.build ?? 'compiled') !== 'none') {
    const hash = (ref: { artifactId: string; version: number }) => f.service.artifacts.get(ref).contentHash;
    const compiled = (options.build ?? 'compiled') === 'compiled';
    const report = assertContract<DesignCodePackageBuildReport>('DesignCodePackageBuildReport', {
      buildId: id(), moduleRef: { moduleId: module.module.moduleId, version: 1 }, moduleContentHash: version.contentHash, projectId: f.project.projectId,
      status: compiled ? 'compiled' : 'failed', executionVerified: false, entry: 'Main.cs',
      sources: [{ path: 'Main.cs', artifactRef: entry, contentHash: hash(entry) }, { path: 'lib/Geometry.cs', artifactRef: helper, contentHash: hash(helper) }],
      profileId: 'fixture-profile', profileHash: 'sha256:' + '1'.repeat(64), environment: { runtime: 'rhino', runtimeVersion: options.environment ?? '8', plugins: [] },
      compiler: { version: '4.8', runtimeVersion: '8.0', contentHash: 'sha256:' + '2'.repeat(64), dotnetHash: 'sha256:' + '3'.repeat(64), targetFramework: 'net8.0' },
      references: [{ name: 'RhinoCommon', version: '8.0', contentHash: 'sha256:' + '4'.repeat(64) }], referenceSetHash: 'sha256:' + '5'.repeat(64),
      diagnostics: compiled ? '' : 'CS0246: The type or namespace name could not be found', exitCode: compiled ? 0 : 1, ...(compiled ? { assembly: { contentHash: 'sha256:' + '6'.repeat(64), size: 2048 } } : { failure: 'compiler_diagnostics' }), createdAt: now(),
    });
    f.service.store.put('design_code_package_build', report.buildId, report);
  }
  const role = { ...f.role(), use: options.use ?? 'edit' as const, ...(options.use === 'read' ? { requiredOperations: [] } : {}) };
  return { module, entry, helper, frozen: await f.freeze('Package ' + id(), { documentRoles: [role], nodes: [{ instanceId: 'massing', title: 'Massing', kind: 'module', moduleRef: { moduleId: module.module.moduleId, version: 1 }, ports: [], documentRoleId: 'model' }], relations: [], publicPorts: [] }) };
}
const refused = async (f: WorkflowFixture, input: Parameters<WorkflowFixture['runtime']['submit']>[1], pattern: RegExp) => {
  await assert.rejects(f.runtime.submit(actor, input), pattern);
  assert.equal(f.service.store.all('run').length, 0); assert.equal(f.submissions.length, 0);
};

test('3.4 a compiled package runs as entry plus separate support files through the existing code lane', async t => {
  const f = await workflowFixture(t, { mutating: true, codeLanes: ['CSharpCode', 'CSharpCodePackage'] });
  const flow = await packageWorkflow(f);
  const accepted = await f.runtime.submit(actor, flow.frozen.input);
  await f.settled(accepted.runId);
  const run = f.service.getRun(actor, accepted.runId).run;
  assert.equal(run.outcome, 'succeeded', JSON.stringify(run.error));
  assert.equal(f.submissions.length, 1);
  const call = f.submissions[0]!.operationOrCode as Extract<ExecutionSubmit['operationOrCode'], { kind: 'code' }>;
  assert.equal(call.kind, 'code'); assert.equal(call.lane, 'CSharpCode');
  assert.deepEqual(call.codeArtifactRef, flow.entry, 'the entry script is dispatched as itself');
  assert.equal(readFileSync(f.service.artifacts.path(call.codeArtifactRef), 'utf8'), 'var area = Geometry.Area(Width, Depth);', 'nothing was concatenated into the entry');
  assert.deepEqual(call.supportFiles, [{ path: 'lib/Geometry.cs', artifactRef: flow.helper }]);
  const prepared = f.service.store.all<{ prepared: { build: { buildId: string }; hostEnvironment: { runtimeVersion: string }; supportFiles: unknown[] } }>('prepared_code_package');
  assert.equal(prepared.length, 1, 'the source, build and host environment identities are recorded with the dispatch');
  assert.equal(prepared[0]!.prepared.hostEnvironment.runtimeVersion, '8');
  assert.deepEqual(f.runtime.read(actor, accepted.runId).nodeExecutions.map(node => node.instancePath), [['massing']]);
});

test('3.4 missing lane, missing or failed build, a build for another environment and a read-only role are refused before any run', async t => {
  const noLane = await workflowFixture(t, { mutating: true });
  await refused(noLane, (await packageWorkflow(noLane)).frozen.input, /code_package_lane_unavailable/);
  const f = await workflowFixture(t, { mutating: true, codeLanes: ['CSharpCode', 'CSharpCodePackage'] });
  await refused(f, (await packageWorkflow(f, { build: 'none' })).frozen.input, /code_package_build_required/);
  await refused(f, (await packageWorkflow(f, { build: 'failed' })).frozen.input, /code_package_build_failed/);
  await refused(f, (await packageWorkflow(f, { environment: '7' })).frozen.input, /code_package_build_environment_mismatch/);
  await refused(f, (await packageWorkflow(f, { use: 'read' })).frozen.input, /effects exceed its frozen document role/);
});
