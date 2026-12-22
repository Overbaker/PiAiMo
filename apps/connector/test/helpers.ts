// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { executionDigest } from '@aimo/contracts/executor';
import type { ExecutionSubmit, ArtifactRef, DiscoveryResult } from '@aimo/contracts/executor';
import type { ArtifactPort, ArtifactOutput } from '../src/artifacts.js';
import { Journal } from '../src/journal.js';
import type { PreparedRequest } from '../src/journal.js';
import { ConnectorEngine } from '../src/engine.js';
import type { ProcessTableProbe } from '../src/process-table.js';
import type { ExecutionAdapter } from '../src/engine.js';
import { observeHostProcess } from '../src/host-process.js';
import { contentHash } from '../src/artifacts.js';

export const hostId = 'a80ff3be-5e4e-41e6-8af6-77f50c7e4c81';
export const documentId = 'd80ff3be-5e4e-41e6-8af6-77f50c7e4c82';
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
export async function submit(changes: Partial<ExecutionSubmit> = {}): Promise<ExecutionSubmit> {
  const input: ExecutionSubmit = {
    executionId: randomUUID(), projectId: 'project-one', runId: 'run-one', conversationId: 'conversation-one', agentId: 'agent-one',
    requestDigest: 'sha256:' + '0'.repeat(64), deadlineUtc: new Date(Date.now() + 120_000).toISOString(),
    target: { kind: 'router_local', deviceId: 'device-one' }, operationOrCode: { kind: 'operation', name: 'test_read', version: '1.0.0', parameters: {} }, inputBindings: [], ...changes,
  };
  input.requestDigest = await executionDigest(input);
  return input;
}
export const success = (runId?: string): Record<string, unknown> => ({ RunId: runId, Status: 'Succeeded', Success: true, ErrorCode: '', ErrorDetail: '', Summary: 'Done', CompilationPhase: 'None', CompileSucceeded: false, CompileDiagnostics: [], Effects: null, TargetInfo: null, Warnings: [], Payload: null });

export class FakeArtifacts implements ArtifactPort {
  outputs: ArtifactOutput[] = [];
  downloads: ArtifactRef[] = [];
  inputBytes = Buffer.from('return 1;');
  failUpload = false;
  async download(ref: ArtifactRef) { this.downloads.push(ref); return { path: '/managed/input.gh', bytes: this.inputBytes }; }
  async upload(output: ArtifactOutput) {
    if (this.failUpload) throw new Error('upload lost');
    this.outputs.push(output);
    return { artifactId: 'artifact-' + output.key.replace(/[^a-z0-9_-]/gi, '-'), version: 1 };
  }
}
export class FakeAdapter implements ExecutionAdapter {
  artifacts = new FakeArtifacts();
  dispatched: PreparedRequest[] = [];
  queried: string[] = [];
  cancelled: string[] = [];
  prepareGate?: ReturnType<typeof deferred<void>>;
  executeGate?: ReturnType<typeof deferred<Record<string, unknown>>>;
  queryResult: Record<string, unknown> = {};
  cancelCode = 'CancelAccepted';
  observedHosts = new Map<string, Record<string, unknown>>();
  router = {
    listInstances: async () => [...this.observedHosts.values()],
    getRun: async (id: string) => { this.queried.push(id); return this.queryResult; },
    cancelRun: async (id: string) => { this.cancelled.push(id); return this.cancelCode; },
  };
  async discover(): Promise<DiscoveryResult> {
    return { targets: { deviceId: 'device-one', observedAt: null, completeness: 'unknown', targets: [] }, capabilities: { deviceId: 'device-one', catalogHash: contentHash('fake'), observedAt: null, completeness: 'unknown', routerStatus: 'Unknown', hostStatus: 'Unknown', operations: [], codeLanes: [], supportsHostContinuation: false } };
  }
  async prepare(input: ExecutionSubmit, runId: string): Promise<PreparedRequest> {
    await this.prepareGate?.promise;
    const target = input.target.kind === 'host_handle' ? input.target.metadata : input.target.kind === 'host_selector' ? input.target : undefined;
    if (target && !this.observedHosts.has(target.hostInstanceId)) this.observedHosts.set(target.hostInstanceId, {
      HostInstanceId: target.hostInstanceId, Kind: target.targetKind, State: 'Ready', ProcessId: 123 + this.observedHosts.size, ProcessStartUtc: '2026-01-01T00:00:00.000Z',
    });
    let hostProcess;
    try { hostProcess = this.router.listInstances ? observeHostProcess(input.target, await this.router.listInstances()) : undefined; } catch { /* optional fixture evidence */ }
    return { verb: 'Execute', request: { runId, deadlineUtc: input.deadlineUtc, parameters: {} }, ...(hostProcess ? { hostProcess } : {}) };
  }
  async dispatch(prepared: PreparedRequest) { this.dispatched.push(prepared); return { value: this.executeGate ? await this.executeGate.promise : success(String(prepared.request.runId)) }; }
}
export function harness(capacity = 100, processTableProbe: ProcessTableProbe = async processId => ({ state: 'unknown', processId })) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-connector-'));
  const journal = new Journal(join(directory, 'journal.sqlite'), 'test-identity', true, capacity);
  const adapter = new FakeAdapter();
  const engine = new ConnectorEngine('device-one', journal, adapter, 4, processTableProbe);
  return { directory, journal, adapter, engine, close() { journal.close(); rmSync(directory, { recursive: true, force: true }); } };
}
