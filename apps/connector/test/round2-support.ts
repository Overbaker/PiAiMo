// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createServer } from 'node:net';
import type { Socket, Server } from 'node:net';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { field } from '../src/generated/router-client.js';
import { hostId, documentId, deferred, success } from './helpers.js';

export type Raw = Record<string, unknown>;
export const selector = { kind: 'host_selector' as const, deviceId: 'device-one', hostInstanceId: hostId, targetKind: 'Rhino' as const, scope: 'RhinoDocument' as const, documentId };
export const targetInfo = () => ({ RhinoDocumentId: documentId, DocumentId: '00000000-0000-0000-0000-000000000000', InstanceId: '00000000-0000-0000-0000-000000000000', TargetGeneration: 3, DocumentName: 'Fixture document', DocumentPath: '', ComponentName: '', DisplayTag: '' });
export function descriptor(name: string) { return { Name: name, Version: '1.0.0', Scope: 'RhinoDocument', ParameterSchema: '{"type":"object","additionalProperties":false,"properties":{}}', ResultSchema: '{"type":"object"}' }; }

/** Real local byte socket; its Router behavior is explicitly a fixture, not a host. */
export class LocalRouterFixture {
  readonly directory = mkdtempSync(join(tmpdir(), 'aimo-round2-wire-'));
  readonly path: string;
  readonly sockets = new Set<Socket>();
  readonly requests: Raw[] = [];
  readonly executionReceived = deferred<Raw>();
  readonly cancelReceived = deferred<Raw>();
  readonly server: Server;
  startedUtc = '2026-09-05T00:00:00.1234567+00:00';
  executions = 0;
  queries = 0;
  statusRequests = 0;
  cancelCode = 'CancelAccepted';
  executionGate?: Promise<unknown>;
  resultFactory?: (verb: string, request: Raw) => Raw;
  errorReply?: { code: string; detail: string };
  queryFactory?: (runId: string) => Raw | null;
  statusFactory?: (count: number) => Raw;
  wrongRequestId = false;
  lastResult: Raw | null = null;
  lastRunId = '';
  constructor(path?: string) {
    this.path = path ?? (process.platform === 'win32' ? '\\\\.\\pipe\\aimo-round2-' + randomUUID() : join(this.directory, 'router.sock'));
    this.server = createServer(socket => {
      this.sockets.add(socket); socket.on('close', () => this.sockets.delete(socket));
      let bytes = Buffer.alloc(0); let handled = false;
      socket.on('data', chunk => {
        bytes = Buffer.concat([bytes, chunk]);
        if (handled || bytes.length < 4 || bytes.length < bytes.readUInt32LE(0) + 4) return;
        handled = true;
        const request = JSON.parse(bytes.subarray(4, bytes.readUInt32LE(0) + 4).toString()) as Raw;
        this.requests.push(request);
        void this.answer(request).then(frame => {
          if (socket.destroyed) return;
          const body = Buffer.from(JSON.stringify(frame)); const header = Buffer.alloc(4); header.writeUInt32LE(body.length);
          socket.write(header.subarray(0, 2)); socket.end(Buffer.concat([header.subarray(2), body]));
        }).catch(() => socket.destroy());
      });
      socket.on('error', () => undefined);
    });
  }
  async start(): Promise<this> { await new Promise<void>((resolve, reject) => { this.server.once('error', reject); this.server.listen(this.path, resolve); }); return this; }
  async close(): Promise<void> { for (const socket of this.sockets) socket.destroy(); await new Promise<void>(resolve => this.server.close(() => resolve())); rmSync(this.directory, { recursive: true, force: true }); }
  private async answer(frame: Raw): Promise<Raw> {
    const verb = String(frame.verb);
    const base = { V: 3, RequestId: frame.requestId, Kind: 'Status', Code: '', Detail: '' };
    if (verb === 'Status') {
      this.statusRequests++;
      return { ...base, Router: this.statusFactory?.(this.statusRequests) ?? { State: 'Listening', ActiveRuns: 0, MaxActiveRuns: 16, TerminalRuns: this.executions, StartedUtc: this.startedUtc, Version: 'fixture' } };
    }
    if (verb === 'ListInstances') return { ...base, Instances: [{ HostInstanceId: hostId, Kind: 'Rhino', State: 'Ready', ProcessId: 4321, ProcessStartUtc: '2026-01-01T00:00:00.000Z', Documents: [{ DocumentId: documentId, DisplayName: 'Fixture document' }], Lanes: [{ Name: 'AiMo.Rhino', State: 'Ready' }] }] };
    if (verb === 'DescribeLane') return { ...base, Kind: 'Error', Code: 'UnknownRequest', Detail: 'Legacy Router fixture' };
    if (verb === 'DescribeCapabilities') return { ...base, Capabilities: { CatalogHash: 'fixture-router-catalog', Operations: [] } };
    if (verb === 'CancelRun') {
      this.cancelReceived.resolve(frame);
      return { ...base, Kind: this.cancelCode === 'RunNotFound' ? 'Error' : 'Status', Code: this.cancelCode, Run: null };
    }
    if (verb === 'GetRun') {
      this.queries++;
      const run = this.queryFactory?.(String(frame.runId));
      return run ? { ...base, Run: run } : { ...base, Kind: 'Error', Code: 'RunNotFound', Detail: String(frame.runId) };
    }
    const request = (verb === 'Execute' ? field(frame.execute, 'run') : frame[verb.toLowerCase()]) as Raw;
    if (verb === 'Execute' && request.operationName === 'describe_capabilities') return { ...base, Kind: 'Result', Execution: { ...success(String(request.runId)), Payload: { Operations: [descriptor('fixture_step'), descriptor('fixture_write')] } } };
    this.executions++; this.lastRunId = String(request.runId); this.executionReceived.resolve(frame);
    await this.executionGate;
    if (this.errorReply) return { ...base, Kind: 'Error', Code: this.errorReply.code, Detail: this.errorReply.detail };
    let result = this.resultFactory?.(verb, request);
    if (!result && verb === 'Sequence') {
      const steps = request.steps as Raw[];
      result = { Ok: true, CompletedSteps: steps.length, FailedStepIndex: -1, ErrorCode: '', ErrorDetail: '', Reports: steps.map((step, index) => ({ ...success(randomUUID()), TargetInfo: targetInfo(), Payload: { index, originalParameters: step.parameters ?? null, originalCode: step.fullCode ?? null } })), Target: targetInfo() };
    }
    if (!result && verb === 'Compose') result = { Ok: true, DisplayLabel: 'Unicode 组件', OutputPath: '', Code: '// Unicode 组件\npublic void Run() { Print("原文保留"); }\n', Report: null, WireApplyReport: null, Target: null };
    result ??= { ...success(String(request.runId)), TargetInfo: targetInfo() };
    this.lastResult = result;
    return { ...base, Kind: 'Result', RequestId: this.wrongRequestId ? randomUUID() : frame.requestId, [verb === 'Execute' ? 'Execution' : verb === 'Sequence' ? 'Sequence' : 'Composer']: result };
  }
}

export async function within<T>(promise: Promise<T>, milliseconds = 3000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([promise, new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('bounded test deadline exceeded')), milliseconds); })]); }
  finally { if (timer) clearTimeout(timer); }
}
