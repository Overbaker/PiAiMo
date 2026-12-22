// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ExecutionResult } from '@aimo/contracts/executor';
import { ConnectorEngine } from '../src/engine.js';
import { Journal } from '../src/journal.js';
import { CloudArtifacts, contentHash } from '../src/artifacts.js';
import { inventorySchema } from './support/gh-inventory.js';
import { AIMO_GH_COMPONENT_TYPE_ID } from '../src/gh-component-discovery.js';
import { RouterAdapter } from '../src/router.js';
import type { RouterPort } from '../src/router.js';
import { RouterClient } from '../src/generated/router-client.js';
import { ArtifactHttpFixture } from './round2-artifact-server.js';
import { LocalRouterFixture, selector, targetInfo, within } from './round2-support.js';
import { documentId, hostId, submit, success } from './helpers.js';

const componentId = 'c80ff3be-5e4e-41e6-8af6-77f50c7e4c83';
const componentTarget = { kind: 'host_selector' as const, deviceId: 'device-one', hostInstanceId: hostId, targetKind: 'Grasshopper' as const, scope: 'GhComponent' as const, documentId, componentId };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
const code = 'public void Run() { Print("组件原文保留"); }\n';
const createdId = 'a80ff3be-5e4e-41e6-8af6-77f50c7e4c84';
const effects = { CreatedCount: 1, DeletedCount: 0, CreatedIds: [createdId], DeletedIds: [], CreatedIdsTruncated: false, DeletedIdsTruncated: false };

/** Discovery is a fixture; actual request/result framing still crosses the local byte socket. */
function componentRouter(client: RouterClient): RouterPort {
  return {
    status: () => client.status(),
    listInstances: async () => [...await client.listInstances(), { HostInstanceId: hostId, Kind: 'Grasshopper', State: 'Ready', Documents: [{ DocumentId: documentId, DisplayName: 'Fixture canvas', SolverState: 'Idle' }], Lanes: [{ Name: 'AiMo.Grasshopper', State: 'Ready' }] }],
    describeCapabilities: () => client.describeCapabilities(), execute: async request => {
      if (request.operationName === 'gh_list_components') return { ...success(String(request.runId)), TargetInfo: { DocumentId: documentId }, Payload: { DocumentId: documentId, Components: [{ InstanceId: componentId, ComponentGuid: AIMO_GH_COMPONENT_TYPE_ID, Name: 'AiMoGH', NickName: 'Fixture' }], TotalCount: 1, Truncated: false } };
      const report = await client.execute(request);
      if (request.operationName === 'describe_capabilities') (report.Payload as { Operations: unknown[] }).Operations.push({ Name: 'gh_list_components', Version: '1.0.0', Scope: 'GhDocument', ParameterSchema: JSON.stringify(inventorySchema), ResultSchema: '{"type":"object"}' });
      return report;
    },
    sequence: request => client.sequence(request), compose: request => client.compose(request),
    getRun: runId => client.getRun(runId), cancelRun: runId => client.cancelRun(runId), call: frame => client.call(frame),
  };
}

for (const includeWireReport of [true, false]) test(`ComponentApply journal reopen preserves body/files and ${includeWireReport ? 'completes delivery' : 'keeps missing wire report incomplete'} without re-execution`, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-round4-apply-'));
  const wire = await new LocalRouterFixture().start();
  const http = await new ArtifactHttpFixture().start();
  let journal: Journal | undefined;
  try {
    const filename = join(directory, 'journal.sqlite');
    const workspace = join(directory, 'workspace');
    journal = new Journal(filename, 'round4-identity', true);
    wire.resultFactory = (_verb, request) => {
      const outputDirectory = join(workspace, String(request.runId)); mkdirSync(outputDirectory, { recursive: true });
      const outputPath = join(outputDirectory, 'applied-component.cs'); writeFileSync(outputPath, code);
      const target = { ...targetInfo(), DocumentId: documentId, InstanceId: componentId, TargetGeneration: 4 };
      const report = { ...success(randomUUID()), TargetInfo: target, TargetHandle: 'fixture-component-handle', Effects: effects, Payload: { result: '组件已写入', PngBase64: png.toString('base64') } };
      return { Ok: true, ErrorCode: '', ErrorDetail: '', DisplayLabel: '组件恢复', Code: code, OutputPath: outputPath, Report: report, WireApplyReport: includeWireReport ? { ...success(randomUUID()), TargetInfo: target, Payload: { connected: 1 } } : null, Target: target };
    };
    const input = await submit({ target: componentTarget, operationOrCode: { kind: 'compose', action: 'ComponentApply', spec: { displayLabel: '组件恢复', summary: 'Retain code and wire results', body: ['Print("组件原文保留");'], wires: [{ sourceInstanceId: createdId, sourceOutput: 'out', targetInstanceId: componentId, targetInput: 'in' }] } } });
    const failingArtifacts = new CloudArtifacts('https://artifact.fixture', http.token, workspace, journal, 64 * 1024 * 1024, async () => { throw new Error('Cloud disconnected after the original Router response'); });
    const first = new ConnectorEngine('device-one', journal, new RouterAdapter('device-one', componentRouter(new RouterClient(undefined, wire.path)), failingArtifacts));
    await first.submit(input); await within(first.drain(), 10_000);
    const original = journal.get(input.executionId)!;
    assert.equal(wire.executions, 1); assert.deepEqual(original.raw, wire.lastResult);
    assert.ok(original.rawFrame); assert.equal(original.snapshot.outcome, 'succeeded');
    assert.equal(original.snapshot.resultCompleteness, 'incomplete'); assert.equal(http.records.size, 0);
    journal.close(); journal = new Journal(filename, 'round4-identity');
    const artifacts = new CloudArtifacts('https://artifact.fixture', http.token, workspace, journal, 64 * 1024 * 1024, http.fetcher);
    const engine = new ConnectorEngine('device-one', journal, new RouterAdapter('device-one', componentRouter(new RouterClient(undefined, wire.path)), artifacts));
    const delivered: ExecutionResult[] = [];
    engine.onEvent = event => { if (event.kind === 'execution.result') delivered.push(structuredClone(event.payload)); };
    await within(engine.recover(), 10_000);
    const recovered = journal.get(input.executionId)!;
    assert.deepEqual(recovered.raw, original.raw); assert.deepEqual(recovered.rawFrame, original.rawFrame);
    assert.equal(recovered.snapshot.routerRunId, original.snapshot.routerRunId);
    assert.equal(recovered.snapshot.outcome, 'succeeded');
    assert.equal(recovered.snapshot.resultCompleteness, includeWireReport ? 'complete' : 'incomplete');
    assert.equal(recovered.result!.sourceEvidence, 'router_response');
    assert.equal(recovered.result!.report!.target!.kind, 'host_handle');
    assert.equal(wire.executions, 1); assert.equal(wire.queries, 0);
    const uploads = [...http.records.values()]; assert.equal(uploads.length, 4);
    for (const uploaded of uploads) {
      assert.equal(uploaded.completed!.artifact.sourceExecutionId, input.executionId);
      assert.equal(uploaded.completed!.artifact.sourceRunId, input.runId);
      assert.equal(uploaded.completed!.artifact.contentHash, contentHash(uploaded.bytes!));
    }
    assert.deepEqual(uploads.find(item => item.request.name === 'preview-0.png')!.bytes, png);
    assert.equal(uploads.find(item => item.request.name === 'component.cs')!.bytes!.toString(), code);
    assert.deepEqual(uploads.find(item => item.request.name === 'applied-component.cs')!.bytes, readFileSync(String(original.raw!.OutputPath)));
    const structured = JSON.parse(uploads.find(item => item.request.name === 'result.json')!.bytes!.toString());
    assert.equal(structured.Code, code); assert.deepEqual(structured.Report.Effects, effects);
    assert.equal(structured.OutputPath, '[managed locally]');
    assert.equal(structured.WireApplyReport?.Payload.connected ?? null, includeWireReport ? 1 : null);
    assert.deepEqual(recovered.result!.report!.dataArtifactRef, uploads.find(item => item.request.name === 'result.json')!.completed!.artifactRef);
    const puts = http.puts;
    await engine.recover(); await engine.submit(input); await engine.drain();
    assert.equal(wire.executions, 1); assert.equal(wire.queries, 0); assert.equal(http.puts, puts); assert.equal(http.records.size, uploads.length);
    if (includeWireReport) {
      assert.ok(delivered.length >= 3); assert.deepEqual(delivered.at(-1), delivered[0]);
      journal.acknowledge(input.executionId, recovered.snapshot.revision); assert.equal(journal.unsettled().length, 0);
      journal.close(); journal = new Journal(filename, 'round4-identity'); assert.equal(journal.unsettled().length, 0);
    } else {
      journal.acknowledge(input.executionId, journal.get(input.executionId)!.snapshot.revision);
      assert.equal(journal.unsettled().length, 1, 'Acknowledgement cannot make a missing wire report complete');
    }
  } finally { journal?.close(); await http.close(); await wire.close(); rmSync(directory, { recursive: true, force: true }); }
});

for (const onFailure of ['Abort', 'Continue'] as const) test(`partial failed ${onFailure} Sequence survives SIGKILL with step effects/files and resumes delivery only`, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-round4-sequence-'));
  const wire = await new LocalRouterFixture().start(); const http = await new ArtifactHttpFixture().start();
  let restored: Journal | undefined; let worker: ReturnType<typeof fork> | undefined;
  try {
    new Journal(join(directory, 'journal.sqlite'), 'round2-identity', true).close();
    wire.resultFactory = (_verb, request) => {
      const outputDirectory = join(directory, 'workspace', String(request.runId)); mkdirSync(outputDirectory, { recursive: true });
      const outputPath = join(outputDirectory, 'prefix-result.ghx'); writeFileSync(outputPath, '<Archive>已完成前缀成果</Archive>\n');
      return { Ok: false, CompletedSteps: onFailure === 'Abort' ? 1 : 2, FailedStepIndex: 1, ErrorCode: 'FixturePartialFailure', ErrorDetail: onFailure === 'Abort' ? '第二步失败，后续步骤未执行' : '第二步和第四步失败，第三步成功', Target: targetInfo(), Reports: [
        { ...success(randomUUID()), TargetInfo: targetInfo(), Effects: effects, Payload: { step: 0, value: '第一步已完成', PngBase64: png.toString('base64'), OutputPath: outputPath } },
        { ...success(randomUUID()), Status: 'Failed', Success: false, ErrorCode: 'FixturePartialFailure', ErrorDetail: '第二步失败', TargetInfo: targetInfo(), Payload: { step: 1, attempted: true } },
        ...(onFailure === 'Continue' ? [
          { ...success(randomUUID()), TargetInfo: targetInfo(), Payload: { step: 2, value: '第三步继续成功' } },
          { ...success(randomUUID()), Status: 'Failed', Success: false, ErrorCode: 'FixtureLaterFailure', ErrorDetail: '第四步继续失败', TargetInfo: targetInfo(), Payload: { step: 3, attempted: true } },
        ] : []),
      ] };
    };
    const input = await submit({ target: selector, operationOrCode: { kind: 'sequence', onFailure, steps: [0, 1, 2, 3].map(() => ({ kind: 'operation' as const, name: 'fixture_step', version: '1.0.0', parameters: {} })) } });
    const config = join(directory, 'worker.json'); writeFileSync(config, JSON.stringify({ directory, pipePath: wire.path, input }));
    worker = fork(fileURLToPath(new URL('./fixtures/round2-recovery-worker.ts', import.meta.url)), [config], { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    let stderr = ''; worker.stderr?.on('data', bytes => { stderr += String(bytes); });
    const checkpoints = new Set<string>();
    await within(new Promise<void>((resolve, reject) => {
      worker!.on('message', message => {
        const observed = message as { checkpoint: string; rawPresent?: boolean; framePresent?: boolean }; checkpoints.add(observed.checkpoint);
        if (observed.checkpoint === 'raw-durable') {
          if (!observed.rawPresent || !observed.framePresent) reject(new Error('Missing original aggregate evidence before SIGKILL'));
          else resolve();
        }
      });
      worker!.once('error', reject); worker!.once('exit', exitCode => reject(new Error(`Worker exited before checkpoint (${exitCode}): ${stderr}`)));
    }), 15_000);
    assert.ok(checkpoints.has('cloud-disconnected'));
    const exited = once(worker, 'exit'); worker.kill('SIGKILL'); await within(exited);
    restored = new Journal(join(directory, 'journal.sqlite'), 'round2-identity');
    const original = restored.get(input.executionId)!;
    assert.deepEqual(original.raw, wire.lastResult); assert.equal(original.snapshot.outcome, 'unknown');
    const artifacts = new CloudArtifacts('https://artifact.fixture', http.token, join(directory, 'workspace'), restored, 64 * 1024 * 1024, http.fetcher);
    const engine = new ConnectorEngine('device-one', restored, new RouterAdapter('device-one', new RouterClient(undefined, wire.path), artifacts));
    await within(engine.recover(), 10_000);
    const recovered = restored.get(input.executionId)!;
    assert.equal(recovered.snapshot.outcome, 'failed'); assert.equal(recovered.snapshot.resultCompleteness, 'complete');
    assert.equal(recovered.result!.report!.code, 'FixturePartialFailure'); assert.equal(recovered.result!.sourceEvidence, 'router_response');
    assert.deepEqual(recovered.raw, original.raw); assert.deepEqual(recovered.rawFrame, original.rawFrame);
    assert.equal(recovered.snapshot.routerRunId, original.snapshot.routerRunId); assert.equal(wire.executions, 1); assert.equal(wire.queries, 0);
    const uploads = [...http.records.values()]; assert.equal(uploads.length, 2);
    const structuredUpload = uploads.find(item => item.request.name === 'result.json')!;
    const structured = JSON.parse(structuredUpload.bytes!.toString());
    assert.equal(structured.Ok, false); assert.equal(structured.CompletedSteps, onFailure === 'Abort' ? 1 : 2); assert.equal(structured.FailedStepIndex, 1);
    assert.equal(structured.Reports.length, onFailure === 'Abort' ? 2 : 4); assert.deepEqual(structured.Reports[0].Effects, effects);
    assert.equal(structured.Reports[0].Payload.value, '第一步已完成'); assert.equal(structured.Reports[1].Status, 'Failed');
    if (onFailure === 'Continue') {
      assert.equal(structured.Reports[2].Status, 'Succeeded'); assert.equal(structured.Reports[2].Payload.value, '第三步继续成功');
      assert.equal(structured.Reports[3].Status, 'Failed'); assert.equal(structured.Reports[3].ErrorCode, 'FixtureLaterFailure');
    }
    assert.equal(structured.Reports[0].Payload.OutputPath, '[managed locally]');
    assert.deepEqual(uploads.find(item => item.request.name === 'preview-0.png')!.bytes, png);
    assert.equal(uploads.some(item => item.request.name === 'prefix-result.ghx'), false, 'native models stay on the device');
    assert.deepEqual(recovered.result!.report!.dataArtifactRef, structuredUpload.completed!.artifactRef);
    for (const uploaded of uploads) { assert.equal(uploaded.completed!.artifact.sourceExecutionId, input.executionId); assert.equal(uploaded.completed!.artifact.contentHash, contentHash(uploaded.bytes!)); }
    const puts = http.puts; await engine.recover(); await engine.submit(input); await engine.drain();
    assert.equal(wire.executions, 1); assert.equal(wire.queries, 0); assert.equal(http.puts, puts); assert.equal(http.records.size, uploads.length);
    restored.acknowledge(input.executionId, recovered.snapshot.revision); assert.equal(restored.unsettled().length, 0);
  } finally {
    if (worker && worker.exitCode === null && worker.signalCode === null) { const exited = once(worker, 'exit'); worker.kill('SIGKILL'); await exited; }
    restored?.close(); await http.close(); await wire.close(); rmSync(directory, { recursive: true, force: true });
  }
});
