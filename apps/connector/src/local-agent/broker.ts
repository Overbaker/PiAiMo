// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mutationPathKey } from './mutation-path.js';
import { protectOwner } from '../security.js';
import { canonicalJson, assertContract, allowedLocalToolKinds, isReadOnlyLocalToolKind, type LocalAgentCommand, type LocalAgentReply, type LocalAgentEvent, type LocalAgentJob, type LocalAgentStart, type JsonObject, type ScopedMcpServer } from '@aimo/contracts/executor';
import { LocalAgentConfig, refusal, localServerId } from './config.js';
import { LocalAgentJournal, type JobRecord } from './journal.js';
import { LocalHttpMcp, LocalMcpOutcomeUnknown } from './http-mcp.js';
import { collectOutputs } from './outputs.js';
import { sendableJob } from './sendable.js';
import { DockerSandbox, type SandboxBackend, type WorkerProcess } from './sandbox.js';
import { SrtWindowsSandbox } from './srt-sandbox.js';
import { AclCleanup, workspaceRootKey } from './srt-acl.js';
export function defaultSandbox(config: LocalAgentConfig): SandboxBackend { return process.platform === 'win32' && !config.read().runtime ? new SrtWindowsSandbox(config.directory) : new DockerSandbox(); }
interface Active { sandbox: string; exitObserved?: boolean; physicalRoot: string; record: JobRecord; process?: WorkerProcess; launch: () => WorkerProcess; fileKey?: string; launched?: number; readyAt?: number; resultAt?: number; dispatched?: boolean; callbacksAbort: AbortController; cancel?: Promise<void>; finishing?: boolean; deadline: NodeJS.Timeout }
export function scopeDigest(scope: unknown): string { return 'sha256:' + createHash('sha256').update(canonicalJson(scope)).digest('hex'); }
/** Local authority for workers; never updates design criteria or launches a host tool directly. */
export class LocalAgentBroker {
  readonly config: LocalAgentConfig;
  readonly sandbox: SandboxBackend;
  readonly journal: LocalAgentJournal;
  onTrace?: (line: string) => void;
  private timings = new Map<string, { admitted: number; active?: Active }>();
  onEvent?: (event: LocalAgentEvent) => void;
  private pumping = false;
  private active = new Map<string, Active>();
  private httpMcp = new LocalHttpMcp();
  private connected = false;
  private stopping = false;
  private ready: Promise<void>;
  private monitor: NodeJS.Timeout;
  private readonly aclCleanup: AclCleanup;
  private readonly revokedRoots = new Map<string, string>();
  constructor(readonly directory: string, readonly deviceId: string, sandbox?: SandboxBackend, config?: LocalAgentConfig) {
    this.config = config ?? new LocalAgentConfig(directory);
    this.sandbox = sandbox ?? defaultSandbox(this.config);
    this.journal = new LocalAgentJournal(join(this.config.directory, 'jobs.sqlite'));
    this.aclCleanup = new AclCleanup(this.config.directory);
    this.ready = this.recover();
    this.monitor = setInterval(() => { void this.ready.then(() => this.reconcileRevocations()).catch(() => { /* retried next tick */ }); for (const active of this.active.values()) { try { this.grant(active.record.start); this.checkServers(active.record); } catch { void this.cancel(active, 'workspace_grant_revoked'); } } }, 1000); this.monitor.unref();
  }
  private async recover(): Promise<void> {
    for (const record of this.journal.all()) if (record.job.phase !== 'terminal') {
      await this.sandbox.stopContainer(record.container);
      record.job.phase = 'terminal'; record.job.outcome = 'unknown'; record.job.error = 'connector_restarted'; this.publish(record, 'result');
    }
    await this.retryAclCleanup();
  }
  private async retryAclCleanup(): Promise<void> {
    if (!this.sandbox.releaseWorkspace) return;
    for (const root of this.aclCleanup.roots()) {
      const key = workspaceRootKey(root);
      const grants = this.config.read().workspaces.filter(grant => workspaceRootKey(grant.path) === key);
      if (grants.every(grant => !grant.enabled)) this.revokedRoots.set(key, grants.map(grant => grant.id + ':' + grant.revision).sort().join(','));
      await this.aclCleanup.release(root, path => this.sandbox.releaseWorkspace!(path));
    }
    await this.reconcileRevocations();
  }
  private checkServers(record: JobRecord): void {
    const config = this.config.read();
    for (const expected of record.servers ?? []) { const server = config.servers.find(s => s.id === expected.id); if (!server || !server.enabled || server.revision !== expected.revision || !server.workspaceIds.includes(record.start.scope.workspaceId)) refusal('local_mcp_grant_stale'); }
  }
  setConnected(value: boolean): void { this.connected = value; if (value) void this.ready.then(() => this.pump()); }
  private grant(start: LocalAgentStart): ReturnType<LocalAgentConfig['require']> {
    if (start.scope.deviceId !== this.deviceId || start.scope.targets.some(t => t.deviceId !== this.deviceId)) refusal('local_agent_device_mismatch');
    if (Date.parse(start.scope.deadlineUtc) <= Date.now()) refusal('local_agent_expired');
    return this.config.require(start.scope.workspaceId, start.scope.grantRevision, start.scope.readOnly, start.scope);
  }
  async handle(input: LocalAgentCommand): Promise<LocalAgentReply> {
    const command = assertContract<LocalAgentCommand>('LocalAgentCommand', input);
    await this.ready;
    try {
      await this.reconcileRevocations();
      if (command.action === 'inventory') {
        const roots = new Map(this.config.read().workspaces.map(grant => [grant.id, workspaceRootKey(grant.path)]));
        const workspaces = this.config.workspaces(this.deviceId, command.principalId, command.projectId).map(workspace => workspace.availability === 'available' && this.aclCleanup.has(roots.get(workspace.workspaceId) ?? '') ? { ...workspace, availability: 'unavailable' as const, reason: 'workspace_acl_cleanup_pending' } : workspace);
        const permitted = new Set(workspaces.filter(w => w.enabled && (!command.workspaceId || command.workspaceId === w.workspaceId)).map(w => w.workspaceId));
        const servers = this.config.read().servers.filter(server => server.workspaceIds.some(id => permitted.has(id))).map(server => localServerId(this.deviceId, server.id));
        return { requestId: command.requestId, inventory: { deviceId: this.deviceId, runtime: await this.sandbox.probe(this.sandbox.pin(this.config.read().runtime)), workspaces, servers: await this.discoverServers(servers) } };
      }
      if (command.action === 'start') {
        if (!command.job || command.job.scope.projectId !== command.projectId || (command.principalId && command.job.scope.principalId !== command.principalId)) refusal('local_agent_scope_mismatch');
        return { requestId: command.requestId, job: await this.start(command.job) };
      }
      if (!command.jobId) refusal('local_agent_job_missing');
      const record = this.journal.get(command.jobId); if (!record || record.start.scope.projectId !== command.projectId || (command.principalId && record.start.scope.principalId !== command.principalId)) refusal('local_agent_job_missing');
      const active = this.active.get(command.jobId);
      if (command.action === 'cancel' && active) await this.cancel(active);
      // Records journaled before results were bounded still converge when queried.
      return { requestId: command.requestId, job: sendableJob(this.journal.get(command.jobId)!.job) };
    } catch (error) { return { requestId: command.requestId, error: error && typeof error === 'object' && 'code' in error ? String(error.code) : 'local_agent_unavailable' }; }
  }
  private async discoverServers(selected?: string[], check: () => void = () => {}): Promise<ScopedMcpServer[]> {
    const snapshot = this.config.read(); const pending = snapshot.servers.filter(s => s.enabled && s.url && (!selected || selected.includes(localServerId(this.deviceId, s.id))));
    const signal = AbortSignal.timeout(4000);
    await Promise.all(Array.from({ length: Math.min(4, pending.length) }, async () => {
      let server; while ((server = pending.shift())) { const expected = server;
        await this.httpMcp.discover(expected, signal, () => { check(); const current = this.config.read().servers.find(s => s.id === expected.id); if (!current?.enabled || current.revision !== expected.revision) refusal('local_mcp_grant_stale'); });
      }
    }));
    check(); let bytes = 0;
    return this.config.servers(this.deviceId).filter(s => !selected || selected.includes(s.serverId)).map(s => {
      const view = this.httpMcp.describe(s); bytes += Buffer.byteLength(JSON.stringify(view));
      if (bytes > 512 * 1024) { const { tools: _omitted, ...rest } = view; return { ...rest, status: 'unavailable', reason: 'mcp_catalog_budget' }; }
      return view;
    });
  }
  private async start(start: LocalAgentStart): Promise<LocalAgentJob> {
    const previous = this.journal.get(start.jobId) ?? this.journal.all().find(r => r.start.requestId === start.requestId || (r.start.scope.parentRunId === start.scope.parentRunId && r.start.scope.durableTaskId === start.scope.durableTaskId && r.start.scope.durableCallId === start.scope.durableCallId));
    if (previous) { if (canonicalJson(previous.start) !== canonicalJson(start)) refusal('local_agent_identity_conflict'); return previous.job; }
    if (this.stopping || !this.connected) refusal('local_agent_offline');
    if (!start.operation) refusal('explicit_tool_operation_required');
    if (start.scope.readOnly && !isReadOnlyLocalToolKind(start.operation.kind)) refusal('readonly_operation_refused');
    const workspace = this.grant(start); const config = this.config.read(); const pin = this.sandbox.pin(config.runtime);
    // ACL cleanup remains shared by physical folder, independently of scheduling.
    const physicalRoot = workspaceRootKey(workspace.path);
    if (this.aclCleanup.has(physicalRoot)) refusal('workspace_acl_cleanup_pending');
    if (!pin || start.scope.runtimeVersion !== pin.piVersion) refusal('runtime_version_mismatch');
    const runtime = await this.sandbox.probe(pin);
    if (!runtime.available) refusal('sandbox_backend_unavailable');
    if (!allowedLocalToolKinds(runtime, start.scope.readOnly).includes(start.operation.kind)) refusal('local_operation_unavailable');
    // Recheck identity and authority after the asynchronous probe.
    this.grant(start); if (this.aclCleanup.has(physicalRoot)) refusal('workspace_acl_cleanup_pending');
    if (this.stopping || !this.connected) refusal('local_agent_offline');
    if (this.journal.get(start.jobId) || this.journal.all().some(r => r.start.requestId === start.requestId || (r.start.scope.parentRunId === start.scope.parentRunId && r.start.scope.durableTaskId === start.scope.durableTaskId && r.start.scope.durableCallId === start.scope.durableCallId))) return this.start(start);
    const servers = this.config.read().servers.filter(server => start.scope.mcpServerIds.includes(localServerId(this.deviceId, server.id)));
    if (start.scope.mcpServerIds.some(id => !servers.some(s => localServerId(this.deviceId, s.id) === id))) refusal('local_mcp_not_authorized');
    if (start.operation.serverId && !start.scope.mcpServerIds.includes(start.operation.serverId)) refusal('local_mcp_not_authorized');
    if (start.operation.kind === 'mcp_list' || start.operation.kind === 'mcp_call') {
      const selected = servers.find(server => localServerId(this.deviceId, server.id) === start.operation.serverId);
      if (!selected || start.scope.mcpServerRevisions?.[start.operation.serverId!] !== selected.revision) refusal('local_mcp_grant_stale');
    }
    for (const server of servers) if (!server.enabled || !server.workspaceIds.includes(workspace.id)) refusal('local_mcp_not_authorized');
    const job: LocalAgentJob = { jobId: start.jobId, parentRunId: start.scope.parentRunId, deviceId: this.deviceId, workspaceId: workspace.id, revision: 0, phase: 'accepted', outcome: null, eventSequence: 0, scopeDigest: scopeDigest(start.scope), runtimeVersion: pin.piVersion, outputs: [] };
    const record: JobRecord = { start, job, image: pin.image, container: 'aimo-pi-' + randomUUID().replaceAll('-', ''), servers: servers.map(s => ({ id: s.id, revision: s.revision })) };
    this.timings.set(start.jobId, { admitted: performance.now() });
    this.publish(record, 'state');
    const httpServer = servers.find(s => s.url && localServerId(this.deviceId, s.id) === start.operation.serverId);
    const active: Active = {
      sandbox: runtime.sandbox, physicalRoot, record, callbacksAbort: new AbortController(),
      launch: () => httpServer ? { send: () => {}, stop: async () => true, exited: new Promise(() => {}) }
        : this.sandbox.start({ pin, workspace: this.grant(start), start, container: record.container, servers }, frame => this.frame(start.jobId, frame)),
      deadline: setTimeout(() => { void this.cancel(active, 'local_agent_expired'); }, Math.min(2147483647, Date.parse(start.scope.deadlineUtc) - Date.now())),
    };
    this.timings.get(start.jobId)!.active = active;
    active.deadline.unref(); this.active.set(start.jobId, active);
    this.pump();
    return record.job;
  }
  private mutationKey(active: Active): string | undefined {
    const { operation } = active.record.start;
    if (!['write', 'edit'].includes(operation.kind) || typeof operation.arguments.path !== 'string') return;
    return mutationPathKey(operation.arguments.path, this.grant(active.record.start).path, active.sandbox === 'docker');
  }
  private pump(): void {
    if (this.stopping || !this.connected) return;
    if (this.pumping) { queueMicrotask(() => this.pump()); return; }
    this.pumping = true;
    try {
      const occupied = new Set<string>();
      let running = 0;
      for (const active of this.active.values()) if (active.launched !== undefined) {
        running++; if (active.fileKey) occupied.add(active.fileKey);
      }
      const cap = this.config.maxConcurrentJobs;
      for (const active of this.active.values()) {
        if (active.launched !== undefined || active.finishing) continue;
        try {
          this.grant(active.record.start); this.checkServers(active.record);
          if (this.aclCleanup.has(active.physicalRoot)) refusal('workspace_acl_cleanup_pending');
          const pin = this.sandbox.pin(this.config.read().runtime);
          if (!pin || pin.image !== active.record.image || pin.piVersion !== active.record.job.runtimeVersion) refusal('runtime_version_mismatch');
          active.fileKey = this.mutationKey(active);
        } catch (error) {
          void this.cancel(active, error && typeof error === 'object' && 'code' in error ? String(error.code) : 'workspace_grant_revoked'); continue;
        }
        const blocked = active.fileKey && occupied.has(active.fileKey);
        // Reserve keys of earlier queued mutations as well, preserving admission order.
        if (active.fileKey) occupied.add(active.fileKey);
        if (blocked || running >= cap) continue;
        active.launched = performance.now(); running++;
        try {
          const worker = active.process = active.launch();
          void worker.exited.then(() => {
            active.exitObserved = true;
            if (this.active.get(active.record.job.jobId) !== active) return;
            if (active.finishing) {
              if (active.record.job.phase === 'terminal') { this.active.delete(active.record.job.jobId); this.pump(); }
              return;
            }
            clearTimeout(active.deadline); this.active.delete(active.record.job.jobId);
            active.record.job.phase = 'terminal'; active.record.job.outcome = 'unknown'; active.record.job.error = 'worker_exited';
            this.publish(active.record, 'result'); this.pump();
          });
          const server = this.config.read().servers.find(s => s.url && localServerId(this.deviceId, s.id) === active.record.start.operation.serverId);
          if (server) void this.runHttp(active, server);
        } catch { void this.finish(active, 'failed', 'worker_start_failed'); }
      }
    } finally { this.pumping = false; }
  }
  private async runHttp(active: Active, server: import('./config.js').McpGrant): Promise<void> {
    active.readyAt = performance.now(); active.dispatched = true; active.record.job.phase = 'running'; this.publish(active.record, 'state');
    const operation = active.record.start.operation;
    const check = () => { this.grant(active.record.start); this.checkServers(active.record); if (active.finishing) refusal('local_agent_not_running'); };
    try {
      let result: JsonObject;
      if (operation.kind === 'mcp_list') {
        const servers = await this.discoverServers([operation.serverId!], check); result = { servers: servers as unknown as JsonObject[] };
      } else if (operation.kind === 'mcp_call') {
        result = await this.httpMcp.call(server, String(operation.arguments.toolName), (operation.arguments.arguments ?? {}) as JsonObject, active.callbacksAbort.signal, check);
      } else refusal('local_mcp_operation_invalid');
      if (active.finishing) return;
      active.resultAt = performance.now(); active.record.job.result = result; await this.finish(active, result.isError === true ? 'failed' : 'succeeded');
    } catch (error) { if (!active.finishing) { active.resultAt = performance.now(); await this.finish(active, error instanceof LocalMcpOutcomeUnknown ? 'unknown' : 'failed', 'local_mcp_execution_failed'); } }
  }
  private frame(jobId: string, frame: Record<string, unknown>): void {
    const active = this.active.get(jobId); if (!active || active.record.job.phase === 'terminal' || active.finishing) return;
    try {
      this.grant(active.record.start); this.checkServers(active.record);
      if (frame.type === 'ready') {
        if (active.dispatched || frame.piVersion !== active.record.job.runtimeVersion || frame.protocolVersion !== 2 || frame.mode !== 'tool-executor') throw new Error('worker_manifest_mismatch');
        active.readyAt = performance.now(); active.dispatched = true; active.record.job.phase = 'running'; this.publish(active.record, 'state');
        active.process?.send({ type: 'execute', executionId: jobId, operation: active.record.start.operation });
      } else if (frame.type === 'result' && active.dispatched && frame.executionId === jobId) {
        active.resultAt = performance.now();
        if (frame.result && typeof frame.result === 'object' && !Array.isArray(frame.result)) active.record.job.result = frame.result as JsonObject;
        else if (frame.ok === true) throw new Error('worker_result_invalid');
        void this.finish(active, frame.ok === true ? 'succeeded' : frame.unknown === true ? 'unknown' : 'failed', frame.ok === true ? undefined : 'tool_execution_failed');
      } else throw new Error('worker_protocol_refused');
    } catch { void this.cancel(active, 'local_tool_protocol_refused'); }
  }
  private async finish(active: Active, outcome: LocalAgentJob['outcome'], error?: string): Promise<void> {
    if (active.record.job.phase === 'terminal' || active.finishing) return;
    active.finishing = true; active.callbacksAbort.abort();
    // Wait for the stop attempt before recording the terminal outcome.
    const stopped = active.process ? await active.process.stop().catch(() => false) : true;
    // An unconfirmed stop must keep its slot and file lock until exit is observed.
    clearTimeout(active.deadline); if (stopped || active.exitObserved) this.active.delete(active.record.job.jobId);
    if (stopped && outcome === 'succeeded') { try { const grant = this.grant(active.record.start); active.record.job.outputs = collectOutputs(grant.path, active.record.job.jobId); } catch { outcome = 'failed'; error = 'output_registration_refused'; } }
    active.record.job.phase = 'terminal'; active.record.job.outcome = stopped ? outcome : 'unknown';
    if (error) active.record.job.error = error;
    this.publish(active.record, 'result'); this.pump();
  }
  private cancel(active: Active, error?: string): Promise<void> {
    if (active.cancel) return active.cancel;
    if (active.finishing || active.record.job.phase === 'terminal') return Promise.resolve();
    active.record.job.phase = 'cancelling'; this.publish(active.record, 'state');
    try { active.process?.send({ type: 'cancel' }); } catch { /* Still stop the container. */ }
    active.cancel = this.finish(active, active.dispatched ? 'unknown' : 'cancelled', error); return active.cancel;
  }
  private publish(record: JobRecord, type: LocalAgentEvent['type'], text?: string): void {
    record.job.revision++; record.job.eventSequence++;
    const sendable = sendableJob(record.job);
    // The bounded form travels and is journaled; the full observation stays on this device, readable by its owner only.
    if (sendable !== record.job) { try { const path = join(this.config.directory, 'withheld', record.job.jobId + '.json'); mkdirSync(join(this.config.directory, 'withheld'), { recursive: true }); protectOwner(join(this.config.directory, 'withheld'), true); writeFileSync(path, JSON.stringify(record.job)); protectOwner(path); } catch { /* the bounded form is still authoritative */ } record.job = sendable; }
    this.journal.put(record);
    if (record.job.phase === 'terminal') {
      const timing = this.timings.get(record.job.jobId); const active = timing?.active;
      const elapsed = (from?: number, to?: number) => from === undefined || to === undefined ? 'na' : Math.max(0, Math.round(to - from));
      const extra = Object.entries(active?.process?.timing ?? {}).map(([key, value]) => ` ${key}=${Math.round(value)}`).join('');
      try { this.onTrace?.(`local_agent_job_timing jobId=${record.job.jobId} kind=${record.start.operation.kind} queuedMs=${elapsed(timing?.admitted, active?.launched)} launchMs=${elapsed(active?.launched, active?.readyAt)} execMs=${elapsed(active?.readyAt, active?.resultAt)} totalMs=${elapsed(timing?.admitted, performance.now())} outcome=${record.job.outcome}${extra}`); } catch { /* Logging cannot change job state. */ }
      this.timings.delete(record.job.jobId);
    }
    try { this.onEvent?.({ jobId: record.job.jobId, sequence: record.job.eventSequence, type, job: structuredClone(record.job), ...(text ? { text } : {}) }); } catch { /* Journal is authoritative through disconnect. */ }
  }
  private async reconcileRevocations(): Promise<void> {
    if (!this.sandbox.releaseWorkspace) return;
    const grants = this.config.read().workspaces;
    const roots = new Map(grants.map(grant => [workspaceRootKey(grant.path), grant.path]));
    for (const [key, root] of roots) {
      const matching = grants.filter(grant => workspaceRootKey(grant.path) === key);
      // Granted again: its kept grant is in use legitimately (read-only sessions still cannot write it).
      if (matching.some(grant => grant.enabled)) { this.revokedRoots.delete(key); if (!this.aclCleanup.pendingRelease(key)) this.aclCleanup.drop(root); continue; }
      const revision = matching.map(grant => grant.id + ':' + grant.revision).sort().join(',');
      if (this.revokedRoots.get(key) === revision) continue;
      this.aclCleanup.record(root);
      this.revokedRoots.set(key, revision);
      await this.aclCleanup.release(root, async path => {
        await Promise.all([...this.active.values()].filter(active => active.physicalRoot === key).map(active => this.cancel(active, 'workspace_grant_revoked')));
        // A concurrent grant or an unconfirmed stop keeps the durable block in place.
        if (this.config.read().workspaces.some(grant => grant.enabled && workspaceRootKey(grant.path) === key) || [...this.active.values()].some(active => active.physicalRoot === key)) return 'pending';
        return this.sandbox.releaseWorkspace!(path);
      });
    }
  }
  async revokeWorkspace(workspaceId: string): Promise<void> {
    await this.ready;
    await Promise.allSettled([...this.active.values()].filter(active => active.record.start.scope.workspaceId === workspaceId).map(active => this.cancel(active, 'workspace_grant_revoked')));
    await this.reconcileRevocations();
  }
  stop(): void { this.stopping = true; this.connected = false; clearInterval(this.monitor); for (const active of this.active.values()) void this.cancel(active, 'connector_stopping'); }
  async drain(): Promise<void> { this.stopping = true; await this.ready; await Promise.allSettled([...this.active.values()].map(a => this.cancel(a, 'connector_stopping'))); await this.reconcileRevocations(); }
  private closed = false;
  close(): void { if (!this.closed) { this.closed = true; this.journal.close(); } }
}
