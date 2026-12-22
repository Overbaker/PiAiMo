// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { workflowLaunchStoreText } from './workflow-launch-store.text.js';
import type { Board, CanvasTaskArea, ConversationWorkingSet, DesignWorkflowRun, DesignWorkflowRunSubmit, DesignWorkflowSnapshot, DesignWorkflowVersion, DesignWorkflowView, RouteOperation } from '@aimo/contracts/web';
import { assertContract } from '@aimo/contracts/web';
import { ApiFailure } from '../api.js';
import { expandSnapshot, launchFields, launchInputs, launchIssues, launchRefusalText, locateFailure, roleBlocker, roleCandidates, type LaunchField, type LaunchIssue, type LaunchPlan } from './workflow-launch-model.js';
import { freezeBindings, freezeDefinition } from './workflow-freeze.js';

/** The parts of the canvas controller the launch uses; the controller stays the owner of areas, runs and scopes. */
export interface WorkflowLaunchHost {
  readonly api: { request<T>(operationId: RouteOperation, options?: { params?: Record<string, string>; body?: unknown }): Promise<T> };
  readonly state: { projectId: string; boardId: string; areas: CanvasTaskArea[] };
  readonly principalId?: string;
  workflow(workflowId: string): Promise<Pick<DesignWorkflowView, 'workflow' | 'draft'>>;
  ensureDiscussion(areaId: string): Promise<string>;
  /** The discussion thread the dock follows in the area; defaults to the area's first discussion. */
  threadOf?(areaId: string): string | undefined;
  acceptScope(areaId: string, scope: ConversationWorkingSet): void;
  edit(areaId: string, mutate: (value: CanvasTaskArea) => CanvasTaskArea): Promise<void>;
  requestRunRefresh(): void;
}

export interface LaunchFailure { code: string; text: string; message: string; paths: string[][] }
export interface WorkflowLaunchPanel {
  workflowId: string; areaId: string; title: string;
  /** A version-pinned card runs exactly this published version; absent for the saved draft. */
  version?: number;
  phase: 'freezing' | 'ready' | 'failed' | 'submitting' | 'accepted';
  snapshot?: DesignWorkflowSnapshot; plan?: LaunchPlan; issues: LaunchIssue[];
  fields: LaunchField[]; values: Record<string, string | boolean>;
  scope?: ConversationWorkingSet; selections: Record<string, string>;
  /** A submit whose acceptance is not yet known; another submit re-sends exactly this request. */
  unconfirmed?: boolean;
  failure?: LaunchFailure; message?: string;
  runId?: string; attachError?: string;
}
export interface WorkflowLaunchState { panel?: WorkflowLaunchPanel }
interface SavedLaunch { body: DesignWorkflowRunSubmit }

/** Draft launches keep their original key so a persisted unconfirmed submit still resolves after an upgrade. */
const launchKey = (areaId: string, workflowId: string, version?: number): string => JSON.stringify(version === undefined ? [areaId, workflowId] : [areaId, workflowId, version]);
const samePanel = (panel: WorkflowLaunchPanel | undefined, workflowId: string, areaId: string, version?: number): panel is WorkflowLaunchPanel =>
  !!panel && panel.workflowId === workflowId && panel.areaId === areaId && panel.version === version;

/**
 * "Freeze and run" for a workflow draft. Freezing only prepares an immutable snapshot; a run exists only after
 * the service accepts `submitDesignWorkflowRun`. A submit is single-flight per area and workflow, and its exact
 * request body is persisted before sending until the answer is known, so double clicks, retries after an
 * uncertain answer and reloads re-send one request identity instead of accepting a second run. The accepted
 * run joins the task area; its status then comes from the controller's run refresh and workflow-run store.
 */
export class WorkflowLaunchStore {
  state: WorkflowLaunchState = {};
  private readonly listeners = new Set<() => void>();
  private readonly inflight = new Map<string, Promise<DesignWorkflowRun | undefined>>();
  private readonly freezeIds = new Map<string, string>();
  private readonly bindingIds = new Map<string, string>();
  private readonly unconfirmed = new Map<string, SavedLaunch>();
  private opened = 0;
  constructor(private readonly host: WorkflowLaunchHost) {}

  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  snapshot = (): WorkflowLaunchState => this.state;
  private publish(panel: WorkflowLaunchPanel | undefined): void { this.state = { panel }; for (const listener of this.listeners) listener(); }
  private patch(workflowId: string, areaId: string, patch: Partial<WorkflowLaunchPanel>, version?: number): void {
    const panel = this.state.panel;
    if (samePanel(panel, workflowId, areaId, version)) this.publish({ ...panel, ...patch });
  }
  isSubmitting(areaId: string, workflowId: string, version?: number): boolean { return this.inflight.has(launchKey(areaId, workflowId, version)); }

  /**
   * Opens the panel and freezes the saved draft, or, for a version-pinned card, that exact published version.
   * Freezing never dispatches anything.
   */
  async open(workflowId: string, areaId: string, version?: number): Promise<void> {
    const opened = ++this.opened;
    const unconfirmed = !!this.saved(launchKey(areaId, workflowId, version));
    this.publish({ workflowId, areaId, ...(version !== undefined ? { version } : {}), title: this.state.panel?.workflowId === workflowId ? this.state.panel.title : workflowLaunchStoreText.workflow, phase: this.isSubmitting(areaId, workflowId, version) ? 'submitting' : 'freezing', issues: [], fields: [], values: {}, selections: {}, unconfirmed });
    await this.freeze(workflowId, areaId, opened, version);
  }
  close(): void { this.opened++; this.publish(undefined); }
  refreeze(): Promise<void> { const panel = this.state.panel; return panel ? this.open(panel.workflowId, panel.areaId, panel.version) : Promise.resolve(); }

  private async freeze(workflowId: string, areaId: string, opened: number, version?: number): Promise<void> {
    const current = () => opened === this.opened;
    let view: Pick<DesignWorkflowView, 'workflow' | 'draft'> | undefined;
    try {
      view = await this.host.workflow(workflowId);
      if (!current()) return;
      this.patch(workflowId, areaId, { title: version === undefined ? view.workflow.title : workflowLaunchStoreText.versionTitle(view.workflow.title, version) }, version);
      // The same draft revision (or published version) reuses one request identity, so a repeated freeze is a replay.
      const snapshot = await freezeDefinition(this.host.api, this.freezeIds, workflowId, view, version);
      const plan = await expandSnapshot(snapshot, ref => this.host.api.request<DesignWorkflowVersion>('getDesignWorkflowVersion', { params: { id: ref.workflowId, version: String(ref.version) } }));
      const conversationId = this.host.threadOf?.(areaId) ?? this.host.state.areas.find(area => area.areaId === areaId)?.discussionRefs[0];
      const scope = conversationId ? await this.host.api.request<ConversationWorkingSet>('getWorkingSet', { params: { id: conversationId } }) : undefined;
      if (!current()) return;
      if (scope) this.host.acceptScope(areaId, scope);
      const fields = launchFields(snapshot), selections: Record<string, string> = {};
      for (const role of plan.roles) { const candidates = roleCandidates(role.role, scope); if (candidates.length === 1) selections[role.key] = candidates[0]!.entryId; }
      const previous = this.state.panel;
      const values = Object.fromEntries(fields.map(field => [field.portId, previous?.snapshot?.workflowId === workflowId && previous.values[field.portId] !== undefined ? previous.values[field.portId]! : field.initial]));
      this.patch(workflowId, areaId, { phase: this.isSubmitting(areaId, workflowId, version) ? 'submitting' : 'ready', snapshot, plan, issues: launchIssues(plan), fields, values, ...(scope ? { scope } : {}), selections }, version);
    } catch (error) {
      if (!current()) return;
      // A refused version freeze is located on that version's own nodes, never on the draft's.
      let located: Pick<DesignWorkflowView, 'draft'> | undefined = version === undefined ? view : undefined;
      if (version !== undefined && error instanceof ApiFailure && !this.state.panel?.snapshot) {
        try {
          const published = await this.host.api.request<DesignWorkflowVersion>('getDesignWorkflowVersion', { params: { id: workflowId, version: String(version) } });
          located = { draft: { nodes: published.nodes, relations: published.relations } } as Pick<DesignWorkflowView, 'draft'>;
        } catch { /* The refusal is still shown; it just cannot be located. */ }
        if (!current()) return;
      }
      this.patch(workflowId, areaId, { phase: 'failed', failure: this.failure(error, located) }, version);
    }
  }

  setValue(portId: string, value: string | boolean): void {
    const panel = this.state.panel; if (panel) this.publish({ ...panel, values: { ...panel.values, [portId]: value }, message: undefined });
  }
  select(key: string, entryId: string): void {
    const panel = this.state.panel; if (panel) this.publish({ ...panel, selections: { ...panel.selections, [key]: entryId }, message: undefined });
  }
  fieldErrors(): Record<string, string> { const panel = this.state.panel; return panel ? launchInputs(panel.fields, panel.values).errors : {}; }
  /** Why the open panel cannot submit now; an unconfirmed submit is always re-sendable. */
  blockers(): string[] {
    const panel = this.state.panel; if (!panel) return [workflowLaunchStoreText.noPanel];
    if (panel.unconfirmed) return [];
    if (!panel.snapshot || !panel.plan) return [panel.phase === 'failed' ? workflowLaunchStoreText.freezeFailed : workflowLaunchStoreText.freezing];
    const blockers = panel.issues.map(issue => issue.text);
    for (const role of panel.plan.roles) { const text = roleBlocker(role, roleCandidates(role.role, panel.scope), panel.selections[role.key]); if (text) blockers.push(text); }
    const errors = this.fieldErrors();
    for (const field of panel.fields) if (errors[field.portId]) blockers.push(workflowLaunchStoreText.inputError(field.title, errors[field.portId]));
    return blockers;
  }

  private storageKey(): string { return `aimo.canvas.workflowLaunch.${this.host.principalId}.${this.host.state.projectId}`; }
  private saved(key: string): SavedLaunch | undefined {
    const memory = this.unconfirmed.get(key); if (memory) return memory;
    try {
      const all: unknown = JSON.parse(localStorage.getItem(this.storageKey()) ?? '{}');
      const value = all && typeof all === 'object' ? (all as Record<string, { body?: unknown }>)[key] : undefined;
      return value?.body ? { body: assertContract<DesignWorkflowRunSubmit>('DesignWorkflowRunSubmit', value.body) } : undefined;
    } catch { return undefined; }
  }
  private save(key: string, value: SavedLaunch | undefined): void {
    if (value) this.unconfirmed.set(key, value); else this.unconfirmed.delete(key);
    try {
      const parsed: unknown = JSON.parse(localStorage.getItem(this.storageKey()) ?? '{}');
      const all = parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {};
      if (value) all[key] = value; else delete all[key];
      localStorage.setItem(this.storageKey(), JSON.stringify(all));
    } catch { /* The in-memory record still keeps one identity for this page. */ }
  }

  /** Freezes the document bindings for this snapshot in the area's discussion, then reads the board to admit against. */
  private async request(panel: WorkflowLaunchPanel): Promise<DesignWorkflowRunSubmit> {
    const snapshot = panel.snapshot!, plan = panel.plan!;
    const conversationId = await this.host.ensureDiscussion(panel.areaId);
    const { inputs, errors } = launchInputs(panel.fields, panel.values);
    const firstError = Object.entries(errors)[0]; if (firstError) throw new Error(workflowLaunchStoreText.inputError(panel.fields.find(field => field.portId === firstError[0])?.title, firstError[1]));
    const binding = await freezeBindings(this.host.api, this.bindingIds, { snapshot, plan, conversationId, selections: panel.selections, accept: scope => this.host.acceptScope(panel.areaId, scope) });
    const board = await this.host.api.request<Board>('getBoard', { params: { id: this.host.state.boardId } });
    return { snapshotId: snapshot.snapshotId, bindingId: binding.bindingId, boardId: board.boardId, clientRequestId: crypto.randomUUID(), expectedBoardRevision: board.revision, ...(inputs.length ? { inputs } : {}) };
  }

  /** Submits the run once; a pending submit is joined, an uncertain one is re-sent with the same identity. */
  submit(): Promise<DesignWorkflowRun | undefined> {
    const panel = this.state.panel; if (!panel) return Promise.resolve(undefined);
    const { workflowId, areaId, version } = panel, key = launchKey(areaId, workflowId, version);
    const running = this.inflight.get(key); if (running) return running;
    if (panel.phase === 'accepted') return Promise.resolve(undefined);
    const blockers = this.blockers();
    if (blockers.length) { this.patch(workflowId, areaId, { message: blockers[0] }); return Promise.resolve(undefined); }
    const promise = (async () => {
      this.patch(workflowId, areaId, { phase: 'submitting', message: undefined, failure: undefined }, version);
      let saved = this.saved(key);
      try {
        if (!saved) { saved = { body: await this.request(panel) }; this.save(key, saved); }
        let accepted: DesignWorkflowRun;
        try { accepted = await this.host.api.request<DesignWorkflowRun>('submitDesignWorkflowRun', { body: saved.body }); }
        catch (error) {
          // A board change before admission means nothing was accepted under this identity: start a fresh request once.
          if (!(error instanceof ApiFailure) || error.detail.code !== 'board_revision_conflict' || !this.state.panel?.snapshot) throw error;
          this.save(key, undefined); saved = { body: await this.request(this.state.panel) }; this.save(key, saved);
          accepted = await this.host.api.request<DesignWorkflowRun>('submitDesignWorkflowRun', { body: saved.body });
        }
        this.save(key, undefined);
        this.patch(workflowId, areaId, { phase: 'accepted', runId: accepted.workflowRunId, unconfirmed: false, message: workflowLaunchStoreText.accepted }, version);
        await this.attach(workflowId, areaId, accepted.workflowRunId, version);
        return accepted;
      } catch (error) {
        const uncertain = !(error instanceof ApiFailure) ? !!saved && this.saved(key) === saved : error.status === 0 || error.status >= 500;
        if (!uncertain && (!(error instanceof ApiFailure) || error.detail.code !== 'workflow_request_conflict')) this.save(key, undefined);
        const pending = !!this.saved(key);
        const failure = error instanceof ApiFailure && !uncertain ? this.failure(error) : undefined;
        const text = error instanceof ApiFailure ? launchRefusalText(error.detail.code, error.detail.message) : error instanceof Error ? error.message : workflowLaunchStoreText.submitUnconfirmed;
        this.patch(workflowId, areaId, { phase: 'ready', unconfirmed: pending, ...(failure ? { failure } : {}), message: pending ? workflowLaunchStoreText.uncertain(text) : failure ? undefined : text }, version);
        return undefined;
      } finally { this.inflight.delete(key); }
    })();
    this.inflight.set(key, promise);
    return promise;
  }

  /** The accepted run joins the task area beside its workflow card; the service already owns the run. */
  async attach(workflowId: string, areaId: string, runId: string, version?: number): Promise<void> {
    try {
      await this.host.edit(areaId, current => {
        if (current.runRefs.includes(runId)) return current;
        const card = current.placements.find(value => value.resourceRef.kind === 'workflow' && value.resourceRef.resourceId === workflowId && value.resourceRef.version === version);
        const placed = current.placements.some(value => value.resourceRef.kind === 'task' && value.resourceRef.resourceId === runId);
        const position = card ? { x: card.position.x + card.width + 40, y: card.position.y } : { x: 0, y: 0 };
        return { ...current, runRefs: [...current.runRefs, runId], placements: placed ? current.placements : [...current.placements, { placementId: crypto.randomUUID(), resourceRef: { kind: 'task' as const, resourceId: runId }, position, width: 340, height: 250, collapsed: false, locked: false }] };
      });
      this.patch(workflowId, areaId, { attachError: undefined }, version);
    } catch (error) {
      this.patch(workflowId, areaId, { attachError: workflowLaunchStoreText.attachFailed(error instanceof Error ? error.message : workflowLaunchStoreText.retry) }, version);
    } finally { this.host.requestRunRefresh(); }
  }

  private failure(error: unknown, view?: Pick<DesignWorkflowView, 'draft'>): LaunchFailure {
    const panel = this.state.panel;
    if (!(error instanceof ApiFailure)) return { code: 'client_error', text: error instanceof Error ? error.message : workflowLaunchStoreText.operationFailed, message: '', paths: [] };
    const nodes = panel?.snapshot?.nodes ?? view?.draft.nodes ?? [], relations = panel?.snapshot?.relations ?? view?.draft.relations ?? [];
    return { code: error.detail.code, text: launchRefusalText(error.detail.code, error.detail.message), message: error.detail.message, paths: locateFailure(error.detail.message, nodes, relations, panel?.plan?.instances, error.detail.details) };
  }
}
