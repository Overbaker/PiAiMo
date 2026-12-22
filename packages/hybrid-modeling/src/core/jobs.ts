// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { DefiniteFailure, HybridError, requireThat, type Capability, type Json, type JobPort, type JobRecord, type ModelingInput, type ModuleContext, type ModuleOutput } from './contracts.js';
import { HybridModuleRegistry, type BoundModule } from './registry.js';
import { canonical, nonempty, snapshot } from './validation.js';

/** Reads a provider identity from a checkpoint receipt ({provider, taskId} or {providerJobId}). */
function providerIdentity(receipt: Json): JobRecord['provider'] | undefined {
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) return undefined;
  const r = receipt as Record<string, Json>;
  if (nonempty(r.provider) && nonempty(r.taskId)) return { name: r.provider, jobId: r.taskId };
  if (nonempty(r.providerJobId)) return { name: nonempty(r.provider) ? r.provider : 'unspecified', jobId: r.providerJobId };
  return undefined;
}
export interface ReconcileResult { record: JobRecord; action: 'already_final' | 'recovered' | 'still_unknown' | 'late_result_recorded' | 'not_reconcilable' | 'failure_confirmed'; }

/** A lifecycle wrapper, not a queue or agent scheduler. The owner supplies admission and durable storage. */
export class ModuleJobs {
  constructor(private readonly registry: HybridModuleRegistry, private readonly store: JobPort,
    private readonly id: () => string, private readonly hash: (text: string) => string) {}
  prepare(scope: string, submissionKey: string, capability: Capability, input: ModelingInput) {
    requireThat(scope && submissionKey, 'missing_job_identity');
    const previous = this.store.find(scope, submissionKey);
    if (previous) requireThat(canonical(previous.input) === canonical(input) && previous.manifest.capability === capability, 'submission_conflict');
    const bound = this.registry.bind(capability, input, previous?.profile);
    const record: JobRecord = { id: this.id(), scope, submissionKey,
      requestHash: this.hash(canonical({ capability, input, profile: bound.profile })),
      profile: bound.profile, manifest: bound.manifest, input: snapshot(input), state: 'queued' };
    const admitted = this.store.admit(record);
    return { record: snapshot(admitted), run: async (context: Omit<ModuleContext, 'checkpoint'>) => {
      requireThat(admitted.requestHash === record.requestHash, 'submission_conflict');
      const current = this.store.get(scope, admitted.id); requireThat(current, 'job_not_found');
      if (current.state === 'succeeded') return current;
      requireThat(this.store.update(scope, admitted.id, 'queued', { state: 'running' }), 'job_not_queued');
      const abort = () => { this.store.update(scope, admitted.id, 'running', { state: 'cancelled' }); };
      context.signal.addEventListener('abort', abort, { once: true });
      try {
        const output = await bound.execute({ ...context, checkpoint: this.checkpoint(scope, admitted.id) });
        if (!this.store.update(scope, admitted.id, 'running', { state: 'succeeded', output })) this.recordLate(scope, admitted.id, output);
      } catch (error) {
        // An unclassified exception may follow a paid submission; never imply it is safe to resubmit.
        const definite = error instanceof DefiniteFailure || (error instanceof HybridError && error.code === 'rejected_before_execution');
        const state = context.signal.aborted ? 'cancelled' : definite ? 'failed' : 'unknown';
        this.store.update(scope, admitted.id, 'running', { state, error: error instanceof HybridError ? error.code : 'module_outcome_unknown' });
      } finally { context.signal.removeEventListener('abort', abort); }
      return snapshot(this.store.get(scope, admitted.id)!);
    } };
  }
  cancel(scope: string, id: string): void {
    const record = this.store.get(scope, id); requireThat(record, 'job_not_found');
    if (record.state === 'queued' || record.state === 'running' || record.state === 'interrupted' || record.state === 'unknown') this.store.update(scope, id, record.state, { state: 'cancelled' });
  }
  /** Status query: the recorded facts, including provider identity, without contacting anyone. */
  status(scope: string, id: string): JobRecord { const r = this.store.get(scope, id); requireThat(r, 'job_not_found'); return r; }
  /**
   * After a process restart nothing is running in this process any more. Running jobs become `interrupted`
   * (their provider identity is kept for reconciliation); nothing is re-executed and no model call is started.
   */
  recoverAfterRestart(scope: string): JobRecord[] {
    const changed: JobRecord[] = [];
    for (const r of this.store.list(scope)) if (r.state === 'running' && this.store.update(scope, r.id, 'running', { state: 'interrupted', error: 'process_restarted' })) changed.push(this.status(scope, r.id));
    return changed;
  }
  /**
   * Reconciles an unknown, interrupted or delivery-failed job through the implementation's query-only `recover`.
   * Without a recorded provider identity the outcome stays unknown: a possibly paid submission is never repeated.
   * A cancelled job whose original work finished is recorded as a late result and still cannot publish.
   */
  async reconcile(scope: string, id: string, context: Omit<ModuleContext, 'checkpoint'>): Promise<ReconcileResult> {
    const record = this.status(scope, id);
    if (record.state === 'succeeded' || record.state === 'failed' || record.state === 'queued' || record.state === 'running') return { record, action: 'already_final' };
    if (record.receipt === undefined || !record.provider) return { record, action: 'not_reconcilable' };
    const bound: BoundModule = this.registry.bind(record.manifest.capability, record.input, record.profile);
    if (!bound.recover) return { record, action: 'not_reconcilable' };
    const attempts = (record.attempts ?? 0) + 1;
    let output: ModuleOutput;
    try { output = await bound.recover(record.receipt, { ...context, checkpoint: async () => { throw new HybridError('recovery_cannot_checkpoint'); } }); }
    catch (error) {
      // The provider reported the original work as ended without a result: a known failure, not an unknown outcome.
      if (error instanceof DefiniteFailure && record.state !== 'cancelled' && this.store.update(scope, id, record.state, { state: 'failed', attempts, error: error.code })) return { record: this.status(scope, id), action: 'failure_confirmed' };
      this.store.update(scope, id, record.state, { attempts, error: error instanceof HybridError ? error.code : 'reconcile_failed' });
      return { record: this.status(scope, id), action: 'still_unknown' };
    }
    if (record.state === 'cancelled') { this.recordLate(scope, id, output); return { record: this.status(scope, id), action: 'late_result_recorded' }; }
    if (!this.store.update(scope, id, record.state, { state: 'succeeded', output, attempts })) return { record: this.status(scope, id), action: 'still_unknown' };
    return { record: this.status(scope, id), action: 'recovered' };
  }
  private checkpoint(scope: string, id: string) {
    return async (receipt: Json) => {
      const provider = providerIdentity(receipt);
      requireThat(this.store.update(scope, id, 'running', { receipt: snapshot(receipt), ...(provider ? { provider } : {}) }), 'job_not_running');
    };
  }
  private recordLate(scope: string, id: string, output: ModuleOutput): void {
    const r = this.store.get(scope, id);
    if (r?.state === 'cancelled') this.store.update(scope, id, 'cancelled', { lateResult: { assets: output.assets.map(a => `${a.id}@${a.version}#${a.hash}`), diagnostics: output.diagnostics } });
  }
}
