// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { workflowRunStoreText } from './workflow-run-store.text.js';
import type { ArtifactRef, Board, CanvasTaskArea, ConversationWorkingSet, DesignWorkflowPartialRerunSubmit, DesignWorkflowRun, DesignWorkflowRunInput, DesignWorkflowRunAvailability, DesignWorkflowRunControls, DesignWorkflowRunProjection, DesignWorkflowSnapshot, DesignWorkflowVersion, DesignWorkflowView, Run } from '@aimo/contracts/web';
import type { RouteOperation } from '@aimo/contracts/web';
import { assertContract, canonicalJson } from '@aimo/contracts/web';
import { ApiFailure } from '../api.js';
import { availabilityReasonText, deriveWorkflowRunView, pathKey, workflowRefusalText, type WorkflowRunFacts, type WorkflowRunView } from './workflow-run-model.js';
import { expandSnapshot, launchFields, launchInputs, launchIssues, launchRefusalText, portValueFits, roleBlocker, roleCandidates, type LaunchField, type LaunchIssue, type LaunchPlan } from './workflow-launch-model.js';
import { freezeBindings, freezeDefinition } from './workflow-freeze.js';

/**
 * Root public inputs of a run's frozen snapshot, prefilled with the values that run was accepted with (the service
 * exposes them as `inputs`). A rerun sends them explicitly; changing them makes the rerun a parameter variant of the
 * same workflow, shown in the same run family.
 */
export function rerunFields(run: Pick<DesignWorkflowRun, 'snapshot' | 'inputs'>): LaunchField[] {
  return launchFields(run.snapshot).map(field => {
    // A redefined snapshot keeps a source value only for the same port with the exact same schema (as the service does).
    const frozen = run.inputs?.find(value => value.portId === field.portId && (!value.schema || canonicalJson(value.schema) === canonicalJson(field.schema)));
    if (!frozen || !portValueFits(field.schema, frozen.value)) return field;
    const value = frozen.value;
    return { ...field, initial: field.kind === 'boolean' ? value === true : field.kind === 'json' ? JSON.stringify(value) : String(value) };
  });
}

/** The parts of the canvas controller this store uses; the controller stays the single owner of areas and runs. */
/** The y of a row continuing below `source`: under the source card (at least a slot's height) and its placed results, plus the row gap. */
function rowBelow(area: CanvasTaskArea, source: CanvasTaskArea['placements'][number], run: Run | undefined): number {
  const outputs = new Set([...(run?.deliverableRefs ?? []), ...(run?.artifactRefs ?? [])].map(ref => `${ref.artifactId}@${ref.version}`));
  const bottoms = area.placements.filter(value => value.resourceRef.kind === 'artifact' && outputs.has(`${value.resourceRef.resourceId}@${value.resourceRef.version}`)).map(value => value.position.y + value.height);
  return Math.max(source.position.y + Math.max(260, source.height), ...bottoms) + 60;
}

export interface WorkflowRunHost {
  readonly api: { request<T>(operationId: RouteOperation, options?: { params?: Record<string, string>; body?: unknown }): Promise<T> };
  readonly state: { projectId: string; boardId: string; areas: CanvasTaskArea[]; runs: Run[] };
  edit(areaId: string, mutate: (value: CanvasTaskArea) => CanvasTaskArea): Promise<void>;
  requestRunRefresh(): void;
  readonly principalId?: string;
  /** Rerunning with an edited definition re-freezes the workflow and re-binds its documents in the area's discussion. */
  workflow?(workflowId: string): Promise<Pick<DesignWorkflowView, 'workflow' | 'draft'>>;
  ensureDiscussion?(areaId: string): Promise<string>;
  threadOf?(areaId: string): string | undefined;
  acceptScope?(areaId: string, scope: ConversationWorkingSet): void;
  /** Marks a placement the row layout positions (not a hand-placed card), so it follows its source row's measured bottom. */
  autoRow?(placementId: string): void;
}

/**
 * A rerun on a newly frozen definition instead of the source run's snapshot: the saved draft or one published
 * version, frozen through the domain freeze, with its document roles bound again in the area's discussion. The
 * service compares the new snapshot with the source run and recomputes changed steps and their downstream.
 */
export interface WorkflowRedefine {
  source: 'draft' | number;
  phase: 'freezing' | 'ready' | 'failed';
  snapshot?: DesignWorkflowSnapshot; plan?: LaunchPlan; issues: LaunchIssue[];
  scope?: ConversationWorkingSet; selections: Record<string, string>;
  failure?: string;
}
/** Definitions the workflow can be re-frozen from now. */
export interface WorkflowDefinitionChoices { workflowId: string; draftRevision: number; versions: number[] }

export interface WorkflowRunPanel {
  runId: string;
  /** Selected step paths (pathKey) for a partial rerun. */
  selected: string[];
  /** Edited root public input values; absent fields keep the source run's frozen value. */
  values?: Record<string, string | boolean>;
  preview?: DesignWorkflowRunProjection; previewKey?: string;
  busy?: 'preview' | 'rerun' | 'adopt' | 'refresh';
  message?: string;
  redefine?: WorkflowRedefine;
  choices?: WorkflowDefinitionChoices;
}
export interface WorkflowRunStoreState { facts: Record<string, WorkflowRunFacts>; panel?: WorkflowRunPanel }

type SavedRerun = DesignWorkflowPartialRerunSubmit;
/**
 * One rerun request per source, selection, inputs and definition. The definition is named by its origin (draft or
 * version) rather than its snapshot, so an unconfirmed rerun on an edited definition is re-sent, not re-frozen.
 */
const selectionKey = (runId: string, selected: readonly string[], inputs?: DesignWorkflowRunInput[], definition?: string): string =>
  canonicalJson([runId, [...selected].sort(), ...(inputs || definition ? [inputs ?? null] : []), ...(definition ? [definition] : [])]);
const definitionLabel = (redefine: WorkflowRedefine | undefined): string | undefined => redefine ? (redefine.source === 'draft' ? 'draft' : `v${redefine.source}`) : undefined;
/** Source-run limits a fresh binding resolves; every other limit still applies to a redefined rerun. */
const REBOUND = new Set([availabilityReasonText('binding_not_current'), workflowRunStoreText.noBinding]);

/**
 * Workflow facts for the runs the canvas already follows. It is refreshed from the controller's run refresh,
 * so every layer reads the same service projection; it keeps no execution state of its own. Reruns create a new Durable supervisor through the contract endpoint and
 * are single-flight per source and selection and reuse one persisted request identity until accepted, so
 * repeated clicks, layer changes or a reload never ask the service to accept a second rerun.
 */
export class WorkflowRunStore {
  state: WorkflowRunStoreState = { facts: {} };
  private readonly listeners = new Set<() => void>();
  private readonly notWorkflow = new Set<string>();
  private readonly signatures = new Map<string, string>();
  private readonly inflight = new Map<string, Promise<DesignWorkflowRun | undefined>>();
  private readonly freezeIds = new Map<string, string>();
  private readonly bindingIds = new Map<string, string>();
  private redefining = 0;
  private chain: Promise<void> = Promise.resolve();
  private queued?: Run[];
  private disposed = false;
  constructor(private readonly host: WorkflowRunHost) {}

  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  snapshot = (): WorkflowRunStoreState => this.state;
  dispose(): void { this.disposed = true; this.listeners.clear(); }
  private publish(patch: Partial<WorkflowRunStoreState>): void {
    if (this.disposed) return;
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
  private setFacts(runId: string, patch: Partial<WorkflowRunFacts>): void {
    const current = this.state.facts[runId]; if (!current && !patch.run) return;
    this.publish({ facts: { ...this.state.facts, [runId]: { ...current!, ...patch } } });
  }
  private setPanel(patch: Partial<WorkflowRunPanel>): void { if (this.state.panel) this.publish({ panel: { ...this.state.panel, ...patch } }); }

  view(runId: string): WorkflowRunView | undefined {
    const area = this.areaOf(runId);
    return deriveWorkflowRunView(this.state.facts, runId, { runs: this.host.state.runs, ...(area ? { area } : {}) });
  }
  areaOf(runId: string): CanvasTaskArea | undefined { return this.host.state.areas.find(area => area.runRefs.includes(runId)); }
  isSubmitting(runId: string): boolean { return [...this.inflight.keys()].some(key => (JSON.parse(key) as [string])[0] === runId); }

  /** Follows the controller's run refresh; syncs never overlap and the newest request wins. */
  sync(runs: Run[]): Promise<void> {
    if (this.queued) { this.queued = runs; return this.chain; }
    this.queued = runs;
    this.chain = this.chain.then(async () => { const next = this.queued!; this.queued = undefined; await this.syncNow(next); }).catch(() => undefined);
    return this.chain;
  }
  private async syncNow(runs: Run[], force: ReadonlySet<string> = new Set()): Promise<void> {
    const candidates = runs.filter(run => !this.notWorkflow.has(run.runId));
    for (let index = 0; index < candidates.length && !this.disposed; index += 4) {
      await Promise.all(candidates.slice(index, index + 4).map(async run => {
        if (!this.state.facts[run.runId]) {
          try { this.setFacts(run.runId, { run: await this.host.api.request<DesignWorkflowRun>('getDesignWorkflowRun', { params: { id: run.runId } }) }); }
          catch (error) {
            // Only a definite refusal classifies the run as not a workflow run; transport failures retry next refresh.
            if (error instanceof ApiFailure && error.status >= 400 && error.status < 500) this.notWorkflow.add(run.runId);
            return;
          }
        }
        const signature = `${run.phase}:${run.revision}`;
        if (run.phase === 'terminal' && !force.has(run.runId) && this.signatures.get(run.runId) === signature) return;
        this.signatures.set(run.runId, signature);
        await this.loadDetails(run.runId);
      }));
    }
  }
  private async loadDetails(runId: string): Promise<void> {
    const params = { params: { id: runId } };
    const [availability, projection, controls] = await Promise.allSettled([
      this.host.api.request<DesignWorkflowRunAvailability>('getDesignWorkflowRunAvailability', params),
      this.host.api.request<DesignWorkflowRunProjection>('getDesignWorkflowRunProjection', params),
      this.host.api.request<DesignWorkflowRunControls>('getDesignWorkflowRunControls', params),
    ]);
    const failed = [availability, projection, controls].find(value => value.status === 'rejected') as PromiseRejectedResult | undefined;
    this.setFacts(runId, {
      ...(availability.status === 'fulfilled' ? { availability: availability.value } : {}),
      ...(projection.status === 'fulfilled' ? { projection: projection.value } : {}),
      ...(controls.status === 'fulfilled' ? { controls: controls.value } : {}),
      readError: failed ? (failed.reason instanceof ApiFailure ? workflowRefusalText(failed.reason.detail.code, failed.reason.detail.message) : workflowRunStoreText.readFailed) : undefined,
    });
  }
  /** Re-reads the given runs (default: the open panel's workflow) from the service. */
  async refresh(runIds?: string[]): Promise<void> {
    const ids = runIds ?? (this.state.panel ? this.view(this.state.panel.runId)?.family.map(value => value.runId) ?? [this.state.panel.runId] : []);
    const runs = this.host.state.runs.filter(run => ids.includes(run.runId));
    const known = new Set(runs.map(run => run.runId));
    // Runs just accepted may not be in the controller yet; their workflow facts are still readable.
    await Promise.all(ids.filter(id => !known.has(id) && this.state.facts[id]).map(id => this.loadDetails(id)));
    await this.syncNow(runs, new Set(ids));
  }

  async refreshPanel(): Promise<void> {
    this.setPanel({ busy: 'refresh' });
    try { await this.refresh(); } finally { if (this.state.panel?.busy === 'refresh') this.setPanel({ busy: undefined }); }
  }

  open(runId: string, preselect: string[][] = []): void {
    this.redefining++;
    this.publish({ panel: { runId, selected: [...new Set(preselect.map(pathKey))] } });
    void this.refresh().then(() => this.loadChoices(runId));
  }
  close(): void { this.redefining++; this.publish({ panel: undefined }); }
  showRun(runId: string): void {
    if (!this.state.panel) return;
    this.redefining++; this.publish({ panel: { runId, selected: [] } });
    void this.loadChoices(runId);
  }

  /** Reads which definitions the run's workflow can be re-frozen from (saved draft, published versions). */
  async loadChoices(runId: string): Promise<void> {
    const workflowId = this.state.facts[runId]?.run.snapshot.workflowId;
    if (!workflowId || !this.host.workflow || this.state.panel?.runId !== runId) return;
    try {
      const view = await this.host.workflow(workflowId);
      if (this.state.panel?.runId === runId) this.setPanel({ choices: { workflowId, draftRevision: view.draft.revision, versions: [...view.workflow.publishedVersions].sort((a, b) => b - a) } });
    } catch { /* The source definition stays available; the edited one can be chosen after a refresh. */ }
  }

  /**
   * Re-freezes the saved draft (or one published version) for a rerun of the open run, expands it and prepares
   * its document bindings; `undefined` goes back to the source run's own snapshot and bindings. Nothing is bound
   * or accepted until a preview or rerun is requested.
   */
  async redefine(source: 'draft' | number | undefined): Promise<void> {
    const panel = this.state.panel; if (!panel) return;
    const token = ++this.redefining, current = () => token === this.redefining && this.state.panel?.runId === panel.runId;
    const reset = { preview: undefined, previewKey: undefined, message: undefined, values: undefined };
    if (source === undefined) { this.setPanel({ ...reset, redefine: undefined }); return; }
    const run = this.state.facts[panel.runId]?.run, host = this.host;
    this.setPanel({ ...reset, redefine: { source, phase: 'freezing', issues: [], selections: {} } });
    try {
      if (!run || !host.workflow) throw new Error(workflowRunStoreText.definitionUnread);
      const workflowId = run.snapshot.workflowId, view = await host.workflow(workflowId);
      if (!current()) return;
      const snapshot = await freezeDefinition(host.api, this.freezeIds, workflowId, view, source === 'draft' ? undefined : source);
      const plan = await expandSnapshot(snapshot, ref => host.api.request<DesignWorkflowVersion>('getDesignWorkflowVersion', { params: { id: ref.workflowId, version: String(ref.version) } }));
      const area = this.areaOf(panel.runId), conversationId = area ? host.threadOf?.(area.areaId) ?? area.discussionRefs[0] : undefined;
      const scope = conversationId ? await host.api.request<ConversationWorkingSet>('getWorkingSet', { params: { id: conversationId } }) : undefined;
      if (!current()) return;
      if (scope && area) host.acceptScope?.(area.areaId, scope);
      // The document the source run bound to the same role stays selected while it is still a candidate.
      const selections: Record<string, string> = {};
      for (const role of plan.roles) {
        const candidates = roleCandidates(role.role, scope);
        const previous = run.bindings.find(value => value.roleId === role.role.roleId && canonicalJson(value.instancePath ?? []) === canonicalJson(role.scopePath))?.entryId;
        const chosen = candidates.find(entry => entry.entryId === previous) ?? (candidates.length === 1 ? candidates[0] : undefined);
        if (chosen) selections[role.key] = chosen.entryId;
      }
      this.setPanel({ redefine: { source, phase: 'ready', snapshot, plan, issues: launchIssues(plan), ...(scope ? { scope } : {}), selections } });
    } catch (error) {
      if (!current()) return;
      const failure = error instanceof ApiFailure ? launchRefusalText(error.detail.code, error.detail.message) : error instanceof Error ? error.message : workflowRunStoreText.freezeFailed;
      this.setPanel({ redefine: { source, phase: 'failed', issues: [], selections: {}, failure } });
    }
  }
  selectRole(key: string, entryId: string): void {
    const redefine = this.state.panel?.redefine; if (!redefine) return;
    this.setPanel({ redefine: { ...redefine, selections: { ...redefine.selections, [key]: entryId } }, message: undefined });
  }
  /** Whether the open panel may submit, with the source run's limits a fresh binding resolves removed for a redefined rerun. */
  gate(panel: WorkflowRunPanel): { allowed: boolean; limits: string[] } {
    const view = this.view(panel.runId); if (!view) return { allowed: false, limits: [workflowRunStoreText.runUnread] };
    if (!panel.redefine) return view.rerun;
    const limits = view.rerun.limits.filter(limit => !REBOUND.has(limit));
    return { allowed: limits.length === 0, limits };
  }
  /** Whether a step of the source run may be selected or recomputed. */
  stepRunnable(panel: WorkflowRunPanel, row: WorkflowRunView['nodes'][number]): boolean {
    return row.runnable || !!panel.redefine && row.limits.length > 0 && row.limits.every(limit => REBOUND.has(limit));
  }
  toggle(key: string): void {
    const panel = this.state.panel; if (!panel) return;
    this.setPanel({ selected: panel.selected.includes(key) ? panel.selected.filter(value => value !== key) : [...panel.selected, key], message: undefined });
  }
  /** The rerun's root public inputs: the source run's frozen values unless edited here. */
  fields(runId: string): LaunchField[] {
    const run = this.state.facts[runId]?.run; if (!run) return [];
    const redefined = this.state.panel?.runId === runId ? this.state.panel.redefine?.snapshot : undefined;
    return rerunFields(redefined ? { snapshot: redefined, ...(run.inputs ? { inputs: run.inputs } : {}) } : run);
  }
  setValue(portId: string, value: string | boolean): void {
    const panel = this.state.panel; if (!panel) return;
    this.setPanel({ values: { ...panel.values, [portId]: value }, message: undefined });
  }
  /** Inputs the rerun will send (undefined when the snapshot has no public inputs), their errors and whether they differ from the source run. */
  inputs(panel: WorkflowRunPanel): { inputs?: DesignWorkflowRunInput[]; errors: Record<string, string>; changed: boolean } {
    const fields = this.fields(panel.runId); if (!fields.length) return { errors: {}, changed: false };
    const values = Object.fromEntries(fields.map(field => [field.portId, panel.values?.[field.portId] ?? field.initial]));
    const { inputs, errors } = launchInputs(fields, values);
    const frozen = this.state.facts[panel.runId]?.run.inputs ?? [];
    return { inputs, errors, changed: canonicalJson(inputs.map(value => [value.portId, value.value])) !== canonicalJson(frozen.map(value => [value.portId, value.value])) };
  }

  private storageKey(): string { return `aimo.canvas.workflowRerun.${this.host.principalId}.${this.host.state.projectId}`; }
  /** Request bodies sent but not yet known to be accepted: in memory, and persisted so a reload retries the same identity. */
  private readonly unconfirmed = new Map<string, SavedRerun>();
  private saved(key: string): SavedRerun | undefined {
    const memory = this.unconfirmed.get(key); if (memory) return memory;
    try {
      const value: unknown = JSON.parse(localStorage.getItem(this.storageKey()) ?? '{}');
      const body = value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;
      return body ? assertContract<SavedRerun>('DesignWorkflowPartialRerunSubmit', body) : undefined;
    } catch { return undefined; }
  }
  private save(key: string, body: SavedRerun | undefined): void {
    if (body) this.unconfirmed.set(key, body); else this.unconfirmed.delete(key);
    try {
      const value: unknown = JSON.parse(localStorage.getItem(this.storageKey()) ?? '{}');
      const all = value && typeof value === 'object' ? value as Record<string, unknown> : {};
      if (body) all[key] = body; else delete all[key];
      localStorage.setItem(this.storageKey(), JSON.stringify(all));
    } catch { /* The in-memory record still keeps one identity for this page. */ }
  }
  private async body(runId: string, selected: string[], clientRequestId: string, inputs: DesignWorkflowRunInput[] | undefined, redefine?: WorkflowRedefine): Promise<SavedRerun> {
    const facts = this.state.facts[runId];
    let snapshotId = facts?.run.snapshot.snapshotId, bindingId = facts?.run.bindingSnapshotId;
    if (redefine) {
      // The edited definition's roles are bound again in the area's discussion (one identity per content).
      const area = this.areaOf(runId);
      if (!redefine.snapshot || !redefine.plan || !area || !this.host.ensureDiscussion) throw new Error(workflowRunStoreText.notFrozen);
      const conversationId = await this.host.ensureDiscussion(area.areaId);
      bindingId = (await freezeBindings(this.host.api, this.bindingIds, { snapshot: redefine.snapshot, plan: redefine.plan, conversationId, selections: redefine.selections, accept: scope => this.host.acceptScope?.(area.areaId, scope) })).bindingId;
      snapshotId = redefine.snapshot.snapshotId;
    }
    if (!snapshotId || !bindingId) throw new Error(workflowRunStoreText.bindingRequired);
    const board = await this.host.api.request<Board>('getBoard', { params: { id: this.host.state.boardId } });
    return {
      sourceWorkflowRunId: runId, snapshotId, bindingId,
      boardId: board.boardId, expectedBoardRevision: board.revision, clientRequestId,
      fromInstancePaths: selected.map(key => JSON.parse(key) as [string, ...string[]]),
      // Sent explicitly (the source run's values unless edited), so the request identity names the exact inputs.
      ...(inputs ? { inputs } : {}),
    };
  }

  /** Asks the service which steps a rerun of the selection would recompute; nothing is accepted. */
  async preview(): Promise<void> {
    const panel = this.state.panel; if (!panel) return;
    const { inputs, errors, changed } = this.inputs(panel), redefine = panel.redefine;
    if (!panel.selected.length && !changed && !redefine) return;
    if (redefine) { const blocker = this.definitionBlockers(redefine)[0]; if (blocker) { this.setPanel({ message: blocker }); return; } }
    const firstError = Object.keys(errors)[0]; if (firstError) { this.setPanel({ message: workflowRunStoreText.inputError(this.fields(panel.runId).find(field => field.portId === firstError)?.title, errors[firstError]) }); return; }
    const key = this.previewKey(panel, inputs);
    this.setPanel({ busy: 'preview', message: undefined });
    try {
      const preview = await this.host.api.request<DesignWorkflowRunProjection>('previewDesignWorkflowRerun', { body: await this.body(panel.runId, [...panel.selected].sort(), `preview-${crypto.randomUUID()}`, inputs, redefine) });
      if (this.state.panel?.runId === panel.runId) this.setPanel({ preview, previewKey: key, busy: undefined });
    } catch (error) { this.setPanel({ busy: undefined, message: this.failure(error) }); }
  }

  /** A preview answers for one selection, inputs and exact frozen definition. */
  private previewKey(panel: WorkflowRunPanel, inputs: DesignWorkflowRunInput[] | undefined): string {
    return selectionKey(panel.runId, panel.selected, inputs, panel.redefine ? `${definitionLabel(panel.redefine)}:${panel.redefine.snapshot?.snapshotId ?? ''}` : undefined);
  }
  /** Why a redefined snapshot cannot be bound and submitted yet. */
  definitionBlockers(redefine: WorkflowRedefine): string[] {
    if (redefine.phase === 'freezing') return [workflowRunStoreText.freezing];
    if (redefine.phase === 'failed' || !redefine.plan) return [redefine.failure ?? workflowRunStoreText.definitionFailed];
    const blockers = redefine.issues.map(issue => issue.text);
    for (const role of redefine.plan.roles) { const text = roleBlocker(role, roleCandidates(role.role, redefine.scope), redefine.selections[role.key]); if (text) blockers.push(text); }
    return blockers;
  }

  /** Whether the open panel's selection can be submitted now, and why not. */
  rerunBlockers(): string[] {
    const panel = this.state.panel; if (!panel) return [workflowRunStoreText.noPanel];
    const view = this.view(panel.runId); if (!view) return [workflowRunStoreText.runUnread];
    const { inputs, errors, changed } = this.inputs(panel), fields = this.fields(panel.runId);
    if (!panel.selected.length && !changed && !panel.redefine) return [fields.length ? workflowRunStoreText.chooseStepsOrInputs : workflowRunStoreText.chooseSteps];
    const blockers = [...this.gate(panel).limits, ...(panel.redefine ? this.definitionBlockers(panel.redefine) : [])];
    for (const field of fields) if (errors[field.portId]) blockers.push(workflowRunStoreText.inputError(field.title, errors[field.portId]));
    if (panel.previewKey !== this.previewKey(panel, inputs) || !panel.preview) blockers.push(workflowRunStoreText.previewRequired);
    // Every selected or affected step of the source run must be runnable (a fresh binding resolves binding limits).
    const affected = new Set([...panel.selected, ...(panel.preview?.affectedInstancePaths.map(pathKey) ?? [])]);
    blockers.push(...view.nodes.filter(node => affected.has(node.key) && !this.stepRunnable(panel, node)).map(node => workflowRunStoreText.stepLimit(node.title, node.limits.join(workflowRunStoreText.separator) || workflowRunStoreText.notRunnable)));
    return blockers;
  }

  /** Submits the partial rerun once; a pending identical request is joined, an uncertain one is retried with the same identity. */
  rerun(): Promise<DesignWorkflowRun | undefined> {
    const panel = this.state.panel; if (!panel) return Promise.resolve(undefined);
    const selected = [...panel.selected].sort(), { inputs } = this.inputs(panel), redefine = panel.redefine, key = selectionKey(panel.runId, selected, inputs, definitionLabel(redefine));
    const running = this.inflight.get(key); if (running) return running;
    const blockers = this.rerunBlockers();
    if (blockers.length) { this.setPanel({ message: blockers[0] }); return Promise.resolve(undefined); }
    const promise = (async () => {
      this.setPanel({ busy: 'rerun', message: undefined });
      let body = this.saved(key);
      try {
        if (!body) { body = await this.body(panel.runId, selected, crypto.randomUUID(), inputs, redefine); this.save(key, body); }
        let accepted: DesignWorkflowRun;
        try { accepted = await this.host.api.request<DesignWorkflowRun>('rerunDesignWorkflow', { body }); }
        catch (error) {
          // A board change before admission means nothing was accepted under this identity: start a fresh request once.
          if (!(error instanceof ApiFailure) || error.detail.code !== 'board_revision_conflict') throw error;
          this.save(key, undefined); body = await this.body(panel.runId, selected, crypto.randomUUID(), inputs, redefine); this.save(key, body);
          accepted = await this.host.api.request<DesignWorkflowRun>('rerunDesignWorkflow', { body });
        }
        this.setFacts(accepted.workflowRunId, { run: accepted, sourceRunId: panel.runId });
        await this.attach(panel.runId, accepted.workflowRunId);
        this.save(key, undefined);
        if (this.state.panel?.runId === panel.runId) {
          this.redefining++;
          const definition = redefine ? workflowRunStoreText.definitionSuffix(redefine.source === 'draft' ? workflowRunStoreText.frozenDraft : workflowRunStoreText.publishedVersion(redefine.source)) : '';
          this.publish({ panel: { runId: accepted.workflowRunId, selected: [], message: workflowRunStoreText.accepted(this.view(accepted.workflowRunId)?.ordinal ?? '?', definition) } });
        }
        this.host.requestRunRefresh();
        void this.refresh([panel.runId, accepted.workflowRunId]);
        return accepted;
      } catch (error) {
        const uncertain = !(error instanceof ApiFailure) || error.status === 0 || error.status >= 500;
        if (!uncertain && error instanceof ApiFailure && error.detail.code !== 'workflow_request_conflict') this.save(key, undefined);
        this.setPanel({ busy: undefined, message: uncertain ? workflowRunStoreText.uncertain(this.failure(error)) : this.failure(error) });
        return undefined;
      } finally { this.inflight.delete(key); if (this.state.panel?.busy === 'rerun') this.setPanel({ busy: undefined }); }
    })();
    this.inflight.set(key, promise);
    return promise;
  }

  /** The accepted run joins the source's task area next to its card; the service already owns the run itself. */
  private async attach(sourceRunId: string, runId: string): Promise<void> {
    const area = this.areaOf(sourceRunId); if (!area) return;
    const placementId = crypto.randomUUID(); this.host.autoRow?.(placementId);
    await this.host.edit(area.areaId, current => {
      if (current.runRefs.includes(runId)) return current;
      const source = current.placements.find(value => value.resourceRef.kind === 'task' && value.resourceRef.resourceId === sourceRunId);
      const placements = current.placements.some(value => value.resourceRef.kind === 'task' && value.resourceRef.resourceId === runId) ? current.placements
        : [...current.placements, { placementId, resourceRef: { kind: 'task' as const, resourceId: runId }, position: source ? { x: source.position.x, y: rowBelow(current, source, this.host.state.runs.find(run => run.runId === sourceRunId)) } : { x: 0, y: 0 }, width: 340, height: 250, collapsed: false, locked: false }];
      return { ...current, runRefs: [...current.runRefs, runId], placements };
    });
  }

  /** Sets a verified step output as the basis for future work, replacing other variants of that step. Never writes a host. */
  async adopt(runId: string, stepKey: string, ref: ArtifactRef): Promise<void> {
    const area = this.areaOf(runId), row = this.view(runId)?.nodes.find(node => node.key === stepKey);
    if (!area || !row) return;
    const siblings = new Set(row.variants.map(value => `${value.artifactRef.artifactId}@${value.artifactRef.version}`));
    this.setPanel({ busy: 'adopt', message: undefined });
    try {
      await this.host.edit(area.areaId, current => ({ ...current, adoptedRefs: [...current.adoptedRefs.filter(value => !siblings.has(`${value.artifactId}@${value.version}`)), { artifactId: ref.artifactId, version: ref.version }] }));
      this.setPanel({ busy: undefined, message: workflowRunStoreText.adopted(row.variants.find(value => value.artifactRef.artifactId === ref.artifactId && value.artifactRef.version === ref.version)?.ordinal ?? '?', row.title) });
    } catch (error) { this.setPanel({ busy: undefined, message: this.failure(error) }); }
  }

  private failure(error: unknown): string {
    if (error instanceof ApiFailure) return workflowRefusalText(error.detail.code, error.detail.message);
    return error instanceof Error ? error.message : workflowRunStoreText.unconfirmed;
  }
}
