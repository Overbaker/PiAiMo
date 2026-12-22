// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { assertContract, executionDigest, canonicalJson } from '@aimo/contracts/executor';
import type { ExecutionSubmit, ExecutionReceived, ExecutionSnapshot, ExecutionResult, ExecutionCancelAck, DiscoveryRequest, DiscoveryResult, ArtifactRef, TransferClosure } from '@aimo/contracts/executor';
import { probeProcessTable, type ProcessTableProbe } from './process-table.js';
import { observeHostProcess, compareHostProcess } from './host-process.js';
import { Journal } from './journal.js';
import type { JournalRecord } from './journal.js';
import { RouterAdapter, observeRouter } from './router.js';
import { RouterError, field } from './generated/router-client.js';
import { object, reportSummary, outputArtifacts, resultBodyComplete } from './reports.js';
import { ConnectorFailure, publicError, connectorDiagnostic } from './errors.js';
import { stableDeviceFileReads } from './device-file-reads.js';
import type { FailureContext, FailureStage } from './errors.js';
import type { ApiError } from '@aimo/contracts/executor';
import { DeviceFileDispatchRefusal } from './local-files.js';
import { isNativeModel } from './artifacts.js';

export interface ExecutionAdapter {
  discover: RouterAdapter['discover'];
  prepare: RouterAdapter['prepare'];
  dispatch: RouterAdapter['dispatch'];
  router: Pick<RouterAdapter['router'], 'getRun' | 'cancelRun'> & Partial<Pick<RouterAdapter['router'], 'status' | 'listInstances'>>;
  artifacts: RouterAdapter['artifacts'];
  pinInputs?: (submit: ExecutionSubmit) => void;
  releaseInputs?: (executionId: string) => void;
}
export type EngineEvent = { kind: 'execution.snapshot'; payload: ExecutionSnapshot } | { kind: 'execution.result'; payload: ExecutionResult };

/** No awaited cloud socket or long Router execution lies on the cancellation path. */
export class ConnectorEngine {
  readonly jobs = new Map<string, Promise<void>>();
  private readonly deliveries = new Map<string, Promise<void>>();
  private readonly deliveryAborts = new Map<string, AbortController>();
  // `dispatched` means a send to the Router was attempted. Between the durable intent and the
  // send this process knows it has not happened; an intent inherited from an earlier process
  // cannot exclude a send and counts as dispatched.
  private readonly unsentIntents = new Set<string>();
  onEvent: (event: EngineEvent) => void = () => undefined;
  constructor(readonly deviceId: string, readonly journal: Journal, readonly adapter: ExecutionAdapter, readonly maxConcurrent = 4, readonly processTableProbe: ProcessTableProbe = probeProcessTable) {}
  acknowledge(id: string, revision: number, transferClosed?: TransferClosure): void {
    this.journal.acknowledge(id, revision, transferClosed);
    if (transferClosed) this.deliveryAborts.get(id)?.abort();
  }
  private emit(row: JournalRecord): void {
    if (['terminal', 'suppressed'].includes(row.snapshot.dispatchState) && row.snapshot.outcome !== 'unknown') this.adapter.releaseInputs?.(row.executionId);
    const event: EngineEvent = row.result ? { kind: 'execution.result', payload: row.result } : { kind: 'execution.snapshot', payload: row.snapshot };
    // A send failure leaves the durable revision unacknowledged for retransmission.
    // Transport callbacks cannot change execution facts or prevent Router dispatch.
    try { this.onEvent(event); } catch { /* The journal remains the delivery obligation. */ }
  }
  async submit(value: unknown, expiresAt?: string, stillCurrent: () => boolean = () => true): Promise<ExecutionReceived> {
    const submit = assertContract<ExecutionSubmit>('ExecutionSubmit', value);
    if (submit.target.deviceId !== this.deviceId) throw new ConnectorFailure('device_mismatch', 'Execution is addressed to another paired device.', 'auth');
    if (await executionDigest(submit) !== submit.requestDigest) throw new ConnectorFailure('digest_mismatch', 'Execution digest does not match its immutable request.');
    if (!stillCurrent()) throw new ConnectorFailure('stale_connection_epoch', 'Connection changed before durable execution admission.', 'auth');
    const existing = this.journal.get(submit.executionId);
    let refusal = existing ? undefined
      : Date.parse(submit.deadlineUtc) <= Date.now() || (expiresAt && Date.parse(expiresAt) <= Date.now()) ? new ConnectorFailure('request_expired', 'Expired execution cannot create a new dispatch.')
      : Date.parse(submit.deadlineUtc) > Date.now() + 600_000 ? new ConnectorFailure('deadline_horizon_exceeded', 'Execution deadline exceeds the Router 600 second horizon.')
      : this.jobs.size >= this.maxConcurrent ? new ConnectorFailure('connector_busy', 'Connector concurrent execution limit has been reached.', 'busy') : undefined;
    if (!existing && !refusal) {
      try { this.adapter.pinInputs?.(submit); }
      catch (error) { refusal = error instanceof ConnectorFailure ? error : new ConnectorFailure('device_file_unavailable', 'Device input cannot be pinned for execution.', 'storage'); }
    }
    const { row, fresh } = this.journal.reserve(submit);
    if (fresh && refusal) {
      // A generic command error cannot settle the Cloud's durable dispatch intent.
      // Bind the verified request to a terminal journal record before reporting refusal.
      this.failBeforeDispatch(row.executionId, refusal, 'admission');
    } else if (fresh) {
      // Reserve the concurrency slot synchronously before returning the durable receipt.
      const job = Promise.resolve().then(() => this.dispatch(row.executionId)).catch(error => this.recoverFailure(row.executionId, error, 'dispatch')).finally(() => this.jobs.delete(row.executionId));
      this.jobs.set(row.executionId, job);
    } else if (row.result) queueMicrotask(() => this.emit(row));
    const received = this.journal.get(row.executionId)!;
    return assertContract<ExecutionReceived>('ExecutionReceived', { executionId: received.executionId, requestDigest: submit.requestDigest, revision: received.snapshot.revision, receivedAt: received.receivedAt, dispatchState: received.snapshot.dispatchState });
  }
  private async dispatch(id: string): Promise<void> {
    let row = this.journal.get(id)!;
    if (row.snapshot.dispatchState !== 'pending') { this.emit(row); return; }
    let prepared;
    try { prepared = await this.adapter.prepare(row.submit!, row.snapshot.routerRunId!); }
    catch (error) {
      row = this.journal.get(id)!;
      if (row.snapshot.dispatchState === 'suppressed') { this.emit(row); return; }
      this.failBeforeDispatch(id, error);
      return;
    }
    // Preparation may include process evidence from its existing discovery. It is optional:
    // old or unobservable hosts still dispatch, but cannot later claim process replacement.
    this.unsentIntents.add(id);
    if (!this.journal.beginDispatch(id, prepared, Date.now())) {
      row = this.journal.get(id)!;
      this.unsentIntents.delete(id);
      if (row.snapshot.dispatchState === 'pending') this.failBeforeDispatch(id, new ConnectorFailure('request_expired', 'Execution expired before its dispatch intent was committed.'), 'dispatch');
      else this.emit(row);
      return;
    }
    this.emit(this.journal.get(id)!);
    try {
      this.unsentIntents.delete(id);
      const raw = await this.adapter.dispatch(prepared);
      // This write precedes transformation, uploads, and every public result send.
      this.journal.update(id, current => { current.raw = raw.value; if (raw.frame) current.rawFrame = raw.frame; });
      await this.deliverRaw(id);
    } catch (error) {
      if (error instanceof RouterError) this.journal.update(id, current => {
        current.raw = { source: 'RouterError', code: error.code, detail: error.detail };
        if (error.response) current.rawFrame = error.response;
      });
      if (error instanceof DeviceFileDispatchRefusal) {
        this.failBeforeDispatch(id, error, 'dispatch');
      } else if (error instanceof RouterError && ['ProtocolVersionUnsupported', 'UnauthorizedClient', 'UnknownRequest', 'RouterBusy', 'RouterStopping'].includes(error.code)) {
        const refusal = new ConnectorFailure(error.code, 'Router refused this request before execution admission.', error.code.includes('Busy') ? 'busy' : 'validation');
        refusal.cause = error;
        this.failBeforeDispatch(id, refusal, 'dispatch');
      } else {
        await this.recoverFailure(id, error, 'dispatch');
      }
    }
  }
  /**
   * Sets the public error and, in the same journal transaction, its unredacted diagnostic.
   * The `traceId` is therefore resolvable locally before any event can carry it off the device.
   */
  private recordError(row: JournalRecord, error: unknown, context: FailureContext): void {
    row.snapshot.error = this.persistError(error, row.executionId, context);
    if (row.result) row.result.snapshot = structuredClone(row.snapshot);
  }
  private persistError(error: unknown, executionId: string | undefined, context: FailureContext): ApiError {
    const published = publicError(error, executionId, context);
    published.traceId = this.journal.saveDiagnostic(connectorDiagnostic(error, published, context));
    return published;
  }
  /** Whether a send of this execution to the Router was attempted (see `unsentIntents`). */
  private dispatched(row: JournalRecord): boolean {
    if (row.raw) return true;
    if (this.unsentIntents.has(row.executionId)) return false;
    if (row.snapshot.dispatchState === 'pending' || row.snapshot.dispatchState === 'suppressed') return false;
    return row.result?.sourceEvidence !== 'not_dispatched';
  }
  /**
   * Error for a command that failed outside an execution's own lifecycle. Its diagnostic is
   * persisted before the error is returned; the execution, when known, supplies `dispatched`.
   */
  commandError(error: unknown, executionId?: string, stage?: FailureStage): ApiError {
    const row = executionId ? this.journal.get(executionId) : null;
    return this.persistError(error, executionId, { ...(stage ? { stage } : {}), dispatched: row ? this.dispatched(row) : false });
  }
  /** Nothing reached the Router's execution admission: `dispatched` is always false here. */
  private failBeforeDispatch(id: string, error: unknown, stage?: FailureContext['stage']): void {
    const row = this.journal.update(id, current => {
      if (current.snapshot.dispatchState === 'suppressed') return;
      current.snapshot.dispatchState = 'terminal';
      current.snapshot.outcome = error instanceof ConnectorFailure && error.code.includes('expired') ? 'timed_out' : 'failed';
      current.snapshot.resultCompleteness = 'complete';
      this.recordError(current, error, { ...(stage ? { stage } : {}), dispatched: false });
      current.result = { snapshot: structuredClone(current.snapshot), report: null, sourceEvidence: 'not_dispatched' };
    });
    this.emit(row);
  }
  private async recoverFailure(id: string, error: unknown, stage: FailureStage): Promise<void> {
    const current = this.journal.get(id);
    if (!current) throw error;
    // After the Router answered, what failed is delivering that answer.
    const context: FailureContext = { stage: current.raw && current.raw.source !== 'RouterError' ? 'result_delivery' : stage, dispatched: this.dispatched(current) };
    if (current.transferClosed || current.snapshot.resultCompleteness === 'complete') { this.emit(current); return; }
    if (current.result?.report && current.snapshot.outcome !== 'unknown') {
      const saved = this.journal.update(id, row => { this.recordError(row, error, context); });
      this.emit(saved);
      return;
    }
    if (current.raw && current.raw.source !== 'RouterError') {
      // A successful host outcome with failed uploads stays successful but incomplete.
      try {
        this.checkOriginalIdentity(current);
        const report = reportSummary(current.submit!, current.raw, current.prepared?.verb !== 'Execute');
        const row = this.journal.update(id, row => {
          row.snapshot.dispatchState = 'terminal'; row.snapshot.outcome = report.status; row.snapshot.resultCompleteness = 'incomplete';
          this.recordError(row, error, context);
          row.result = { snapshot: structuredClone(row.snapshot), report, sourceEvidence: 'router_response' };
        });
        this.emit(row);
        return;
      } catch { /* Invalid original report is unresolved, never a synthetic success. */ }
    }
    if (current.snapshot.dispatchState === 'pending') { this.failBeforeDispatch(id, error, stage); return; }
    if (current.snapshot.dispatchState === 'suppressed') { this.emit(current); return; }
    const row = this.journal.update(id, row => {
      if (row.result && row.snapshot.outcome !== 'unknown') return;
      // The public code stays execution_unresolved; the local record keeps the actual cause.
      const unresolved = new ConnectorFailure('execution_unresolved', 'The operation may have executed. Reconcile the original execution; do not repeat it.', 'transport');
      unresolved.cause = error;
      this.recordError(row, unresolved, context);
      row.result = { snapshot: structuredClone(row.snapshot), report: null, sourceEvidence: 'unresolved' };
    });
    this.emit(row);
  }
  private async deliverRaw(id: string): Promise<void> {
    if (this.journal.get(id)?.transferClosed) return;
    const existing = this.deliveries.get(id);
    if (existing) return existing;
    // Claim the original response before any upload awaits, including recovery queries.
    const abort = new AbortController(); this.deliveryAborts.set(id, abort);
    const delivery = Promise.resolve().then(() => this.publishRaw(id, abort.signal)).finally(() => { this.deliveries.delete(id); this.deliveryAborts.delete(id); });
    this.deliveries.set(id, delivery);
    return delivery;
  }
  private async publishRaw(id: string, signal?: AbortSignal): Promise<void> {
    const row = this.journal.get(id)!;
    if (row.transferClosed || !row.raw || !row.submit) return;
    if (row.snapshot.resultCompleteness === 'complete') { this.emit(row); return; }
    this.checkOriginalIdentity(row);
    const report = reportSummary(row.submit, row.raw, row.prepared?.verb !== 'Execute');
    const complete = resultBodyComplete(row.submit, row.raw);
    const outputs = outputArtifacts(row.raw, row.prepared?.verb !== 'Execute');
    if (report.success && row.prepared?.managedOutputPath && isNativeModel(row.prepared.managedOutputPath)) report.localOutputPath = row.prepared.managedOutputPath;
    if (this.adapter.artifacts.outputFiles) outputs.push(...await this.adapter.artifacts.outputFiles(row.prepared?.managedOutputPath && report.success ? { ...row.raw, managedOutput: { outputPath: row.prepared.managedOutputPath } } : row.raw, row.snapshot.routerRunId!));
    const refs: ArtifactRef[] = [];
    for (const output of outputs) {
      if (this.journal.get(id)?.transferClosed) return;
      const ref = await this.adapter.artifacts.upload(output, row.submit, 0, signal);
      if (this.journal.get(id)?.transferClosed) return;
      refs.push(ref);
      if (output.key === 'structured-result' || output.key === 'script-result') report.dataArtifactRef = ref;
    }
    // 8.6: device files hashed at dispatch are reported only if the host succeeded and they are still that version.
    const deviceFileReads = report.success ? await stableDeviceFileReads(row.prepared?.deviceFileReads) : [];
    const saved = this.journal.update(id, current => {
      if (current.result?.report && current.result.report.status !== report.status) throw new ConnectorFailure('terminal_conflict', 'Recovered original response conflicts with the recorded terminal.', 'execution');
      current.snapshot.dispatchState = 'terminal'; current.snapshot.outcome = report.status; current.snapshot.resultCompleteness = complete ? 'complete' : 'incomplete';
      current.snapshot.artifactRefs = refs;
      delete current.snapshot.error;
      current.result = { snapshot: structuredClone(current.snapshot), report, sourceEvidence: 'router_response', ...(deviceFileReads.length ? { deviceFileReads } : {}) };
    });
    this.emit(saved);
  }
  private checkOriginalIdentity(row: JournalRecord): void {
    if (row.prepared?.frame && (!row.rawFrame || field(row.rawFrame, 'requestId') !== field(row.prepared.frame, 'requestId') || field(row.rawFrame, 'v') !== 3 || field(row.rawFrame, 'kind') !== 'Result')) throw new ConnectorFailure('router_result_identity_mismatch', 'Router response frame does not belong to the original request.', 'execution');
    if (row.prepared?.verb === 'Execute' && field(row.raw, 'runId') !== row.snapshot.routerRunId) throw new ConnectorFailure('router_result_identity_mismatch', 'Router response does not belong to the original local run.', 'execution');
  }
  /** Independent activity evidence. Absence, transport failure and elapsed time are not proof. */
  async originalActivity(id: string): Promise<'running' | 'not_running' | 'unknown'> {
    return (await this.originalActivityEvidence(id)).activity;
  }
  async originalActivityEvidence(id: string, processOnly = false): Promise<{ activity: 'running' | 'not_running' | 'unknown'; reason?: 'host_process_replaced' }> {
    if (this.jobs.has(id)) return { activity: 'running' };
    const row = this.journal.get(id);
    if (!row?.snapshot.routerRunId) return { activity: 'unknown' };
    try {
      const readRun = async (): Promise<'running' | 'missing' | 'unknown'> => {
        try {
          const run = await this.adapter.router.getRun(row.snapshot.routerRunId!);
          if (field(run, 'runId') !== row.snapshot.routerRunId) return 'unknown';
          return field(run, 'state') === 'Running' ? 'running' : 'unknown';
        } catch (error) {
          return error instanceof RouterError && error.code === 'RunNotFound' ? 'missing' : 'unknown';
        }
      };
      // Activity queries check Running first. Normal result recovery already reads GetRun;
      // its process-only check adds no duplicate read unless the OS suggests replacement.
      // Every positive replacement verdict is still fenced by readRun below.
      if (!processOnly) {
        const runState = await readRun();
        if (runState !== 'missing') return { activity: runState };
      }
      const target = row.submit?.target;
      if (!target) return { activity: 'unknown' };
      if (target.kind === 'router_local') return { activity: processOnly ? 'unknown' : 'not_running' };
      const original = row.prepared?.hostProcess;
      if (!original) return { activity: 'unknown' };
      const processState = compareHostProcess(target, original, await this.processTableProbe(original.processId));
      if (processState === 'replaced') {
        // Fence the potentially slow OS query with another Router observation; a Running
        // record that appeared while probing must not be bypassed either.
        const latest = await readRun();
        if (latest !== 'missing') return { activity: latest };
        return { activity: 'not_running', reason: 'host_process_replaced' };
      }
      if (processState !== 'same' || processOnly) return { activity: 'unknown' };
      const metadata = target.kind === 'host_handle' ? target.metadata : target;
      // GH has no lane activity report. An alive process with a lost listener remains unknown.
      if (metadata.targetKind !== 'Rhino' || !this.adapter.router.listInstances) return { activity: 'unknown' };
      const instances = await this.adapter.router.listInstances();
      const current = observeHostProcess(target, instances);
      if (!current || compareHostProcess(target, original, { ...current, state: 'alive' }) !== 'same') return { activity: 'unknown' };
      const host = instances.find(instance => field(instance, 'hostInstanceId') === metadata.hostInstanceId && field(instance, 'kind') === 'Rhino');
      if (!host || field(host, 'state') !== 'Ready') return { activity: 'unknown' };
      const lanes = field(host, 'lanes');
      const lane = Array.isArray(lanes) ? lanes.find(lane => field(lane, 'name') === 'AiMo.Rhino') : undefined;
      if (!lane) return { activity: 'unknown' };
      const busy = field(lane, 'uiThreadBusyMs');
      if (busy !== undefined && busy !== null && busy !== 0) return { activity: 'unknown' };
      const latest = await readRun();
      return { activity: latest === 'missing' && !this.jobs.has(id) ? 'not_running' : latest === 'running' ? 'running' : 'unknown' };
    } catch { return { activity: 'unknown' }; }
  }

  async query(id: string): Promise<ExecutionSnapshot> {
    let row = this.journal.get(id);
    if (!row) throw new ConnectorFailure('execution_not_found', 'No local record exists; absence is not proof that a previously dispatched operation never ran.', 'conflict');
    if (row.transferClosed) { this.emit(row); return row.snapshot; }
    const hasTrustedRaw = (current: JournalRecord): boolean => {
      if (!current.raw || !current.submit || current.raw.source === 'RouterError') return false;
      try {
        this.checkOriginalIdentity(current);
        reportSummary(current.submit, current.raw, current.prepared?.verb !== 'Execute');
        return true;
      } catch { return false; }
    };
    // Rejected frames remain evidence, but cannot block a query of the fixed original RunId.
    if (hasTrustedRaw(row) && row.snapshot.resultCompleteness !== 'complete') {
      try { await this.deliverRaw(id); } catch (error) { await this.recoverFailure(id, error, 'recovery'); }
      return this.journal.get(id)!.snapshot;
    }
    if (row.result?.snapshot.resultCompleteness === 'complete') { this.emit(row); return row.snapshot; }
    if (row.prepared?.hostProcess && row.snapshot.outcome === 'unknown' && row.snapshot.dispatchState !== 'pending') {
      const evidence = await this.originalActivityEvidence(id, true);
      if (evidence.reason === 'host_process_replaced') { this.emit(row); return row.snapshot; }
    }
    if (row.snapshot.dispatchState === 'pending') {
      if (Date.parse(row.submit!.deadlineUtc) <= Date.now()) this.failBeforeDispatch(id, new ConnectorFailure('request_expired', 'Undispatched execution expired while its Connector was unavailable.'), 'admission');
      return this.journal.get(id)!.snapshot;
    }
    try {
      const before = await this.checkRouterGeneration(row);
      if (this.journal.get(id)?.transferClosed) return this.journal.get(id)!.snapshot;
      const raw = await this.adapter.router.getRun(row.snapshot.routerRunId!);
      if (this.journal.get(id)?.transferClosed) return this.journal.get(id)!.snapshot;
      const after = await this.checkRouterGeneration(row);
      if (before && after && before !== after) throw new ConnectorFailure('router_process_changed', 'Router changed during original-run recovery; execution remains unresolved.', 'transport');
      const originalRunId = field(raw, 'runId');
      if (originalRunId !== row.snapshot.routerRunId) throw new ConnectorFailure('router_query_identity_mismatch', 'Router query did not return the original execution identity.', 'execution');
      this.journal.update(id, current => { current.lastQuery = raw; });
      const reportValue = field(raw, 'report');
      if (reportValue) {
        if (field(reportValue, 'runId') !== row.snapshot.routerRunId) throw new ConnectorFailure('router_query_identity_mismatch', 'Router terminal report does not belong to the original local run.', 'execution');
        const report = reportSummary(row.submit!, object(reportValue));
        row = this.journal.update(id, current => {
          if (hasTrustedRaw(current) || current.snapshot.resultCompleteness === 'complete') return;
          if (current.result?.report && canonicalJson(current.result.report) !== canonicalJson(report)) throw new ConnectorFailure('terminal_conflict', 'Later Router query conflicts with the recorded terminal report; retain the original outcome and reconcile it.', 'execution');
          current.snapshot.dispatchState = 'terminal'; current.snapshot.outcome = report.status; current.snapshot.resultCompleteness = 'incomplete';
          delete current.snapshot.error;
          current.result = { snapshot: structuredClone(current.snapshot), report, sourceEvidence: 'router_query' };
        });
      } else if (field(raw, 'state') === 'Running') {
        row = this.journal.update(id, current => {
          if (current.snapshot.outcome !== 'unknown') return;
          current.snapshot.dispatchState = 'observed_running'; delete current.snapshot.error; current.result = null;
        });
      } else throw new ConnectorFailure('execution_unresolved', 'Router no longer has a trustworthy record of this execution.', 'transport');
      this.emit(row);
    } catch (error) { await this.recoverFailure(id, error, 'recovery'); }
    return this.journal.get(id)!.snapshot;
  }
  private async checkRouterGeneration(row: JournalRecord): Promise<string | null> {
    const status = this.adapter.router.status;
    if (!status) return null;
    const observation = await observeRouter({ status: () => status.call(this.adapter.router) });
    this.journal.update(row.executionId, current => { current.lastRouterObservation = observation; });
    const original = row.prepared?.routerObservation?.startedUtc;
    if (original && observation.startedUtc !== original) throw new ConnectorFailure('router_process_changed', 'Original Router process is no longer observable; execution remains unresolved.', 'transport');
    return observation.startedUtc;
  }
  async cancel(id: string): Promise<ExecutionCancelAck> {
    let row = this.journal.cancel(id);
    let disposition: ExecutionCancelAck['disposition'] = row.snapshot.dispatchState === 'suppressed' ? 'suppressed' : row.snapshot.dispatchState === 'terminal' ? 'already_terminal' : 'accepted';
    if (row.snapshot.dispatchState !== 'terminal' && row.snapshot.dispatchState !== 'suppressed') {
      try {
        const code = await this.adapter.router.cancelRun(row.snapshot.routerRunId!);
        disposition = code === 'RunAlreadyTerminal' ? 'already_terminal' : code === 'RunNotFound' ? 'not_found' : 'accepted';
        if (!['CancelAccepted', 'RunAlreadyTerminal', 'RunNotFound'].includes(code)) throw new ConnectorFailure('cancel_unconfirmed', 'Router did not acknowledge the cancellation request.', 'transport');
        if (code === 'CancelAccepted' || code === 'RunAlreadyTerminal') row = this.journal.update(id, current => { current.snapshot.cancelState = 'acknowledged'; });
      } catch (error) {
        if (error instanceof RouterError && error.code === 'RunNotFound') disposition = 'not_found';
        else throw new ConnectorFailure('cancel_unconfirmed', 'Cancellation intent is saved, but Router confirmation is unavailable.', 'transport');
      }
    }
    this.emit(row);
    return assertContract<ExecutionCancelAck>('ExecutionCancelAck', { executionId: id, cancelState: row.snapshot.cancelState === 'acknowledged' ? 'acknowledged' : 'requested', disposition, revision: row.snapshot.revision });
  }
  async recover(stillCurrent: () => boolean = () => true): Promise<void> {
    // Only queries and result/artifact retransmission. Never execute from startup recovery.
    for (const row of this.journal.unsettled()) {
      if (!stillCurrent()) return;
      if (!row.submit) { if (row.result) this.emit(row); continue; }
      await this.query(row.executionId);
      const saved = this.journal.get(row.executionId)!;
      if (saved.snapshot.cancelState === 'requested' && saved.snapshot.outcome === 'unknown') await this.cancel(row.executionId).catch(() => undefined);
    }
  }
  async drain(): Promise<void> {
    const results = await Promise.allSettled([...this.jobs.values()]);
    const failed = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (failed) throw failed.reason;
  }
}
