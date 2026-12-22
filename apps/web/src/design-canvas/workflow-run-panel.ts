// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { workflowRunPanelText } from './workflow-run-panel.text.js';
import { createElement as h, useSyncExternalStore, type ReactNode } from 'react';
import type { Artifact, CanvasPlacement, CanvasTaskArea } from '@aimo/contracts/web';
import type { DesignCanvasController } from './controller.js';
import type { ContextMenuItem } from './context-menu.js';
import { Dialog, DialogContent } from '../ui/dialog.js';
import { evidenceText, latestRunOf, layerNodeState, pathKey, supersededOutputs, type WorkflowRunView } from './workflow-run-model.js';
import type { WorkflowRunPanel, WorkflowRunStore, WorkflowRunStoreState } from './workflow-run-store.js';
import { Field } from './workflow-launch-panel.js';
import { roleBlocker, roleCandidates } from './workflow-launch-model.js';

const useRuns = (store: WorkflowRunStore): WorkflowRunStoreState => useSyncExternalStore(store.subscribe, store.snapshot);

/** One line on a workflow run's task card: which run it is, stale steps and whether a rerun is limited. */
export function WorkflowRunCardLine({ controller, runId }: { controller: DesignCanvasController; runId: string }) {
  const store = controller.workflowRuns; useRuns(store);
  const view = store.view(runId); if (!view) return null;
  return h('div', { className: 'workflow-run-line', role: 'group', 'aria-label': workflowRunPanelText.workflowRun },
    h('span', { className: 'workflow-run-chip' }, workflowRunPanelText.workflowOrdinal(view.ordinal)),
    view.staleCount > 0 && h('span', { className: 'workflow-run-chip is-stale' }, workflowRunPanelText.staleSteps(view.staleCount)),
    view.successor && h('span', { className: 'workflow-run-chip' }, workflowRunPanelText.updatedBy(view.successor.ordinal)),
    !view.rerun.allowed && !view.successor && h('span', { className: 'workflow-run-chip is-limited', title: view.rerun.limits.join(workflowRunPanelText.separator), 'aria-label': workflowRunPanelText.limitedTitle(view.rerun.limits.join(workflowRunPanelText.separator)) }, workflowRunPanelText.limited),
    h('button', { type: 'button', className: 'workflow-run-open', onClick: (event: React.MouseEvent) => { event.stopPropagation(); store.open(runId); } }, workflowRunPanelText.variants),
  );
}

/** Context-menu entries for a task card of a workflow run or an output a later run recomputes. */
export function workflowRunMenuItems(controller: DesignCanvasController, area: CanvasTaskArea | undefined, placement: CanvasPlacement | undefined, artifact: Artifact | undefined): ContextMenuItem[] {
  const store = controller.workflowRuns, ref = placement?.resourceRef;
  if (ref?.kind === 'task' && store.state.facts[ref.resourceId]) return [{ id: 'workflow-run', label: workflowRunPanelText.partialRerunMenu, action: () => store.open(ref.resourceId) }];
  const stale = artifact && area ? supersededOutputs(store.state.facts, area.runRefs).get(`${artifact.artifactId}@${artifact.version}`) : undefined;
  return stale ? [{ id: 'workflow-rerun-affected', label: workflowRunPanelText.affectedMenu, action: () => store.open(stale.runId, [stale.instancePath]) }] : [];
}

interface MarkableNode { id: string; data: { actions?: ReactNode[]; manage?: { artifact?: Artifact } } }
/**
 * Adds workflow-run marks to canvas cards from the same store every layer reads: step state on the nodes of a
 * workflow layer (its newest run in this area), and "upstream updated" on root output cards a later run recomputes.
 */
export function markWorkflowRunNodes<T extends MarkableNode>(nodes: T[], controller: DesignCanvasController, _runs: WorkflowRunStoreState, area: CanvasTaskArea | undefined, layer: { workflowId: string; instancePath: string[] } | undefined): T[] {
  const store = controller.workflowRuns;
  if (!area) return nodes;
  const add = (node: T, mark: ReactNode): T => ({ ...node, data: { ...node.data, actions: [...(node.data.actions ?? []), mark] } });
  if (layer) {
    const latest = latestRunOf(store.state.facts, layer.workflowId, area.runRefs); if (!latest) return nodes;
    const view = store.view(latest.run.workflowRunId);
    return nodes.map(node => {
      const path = [...layer.instancePath, node.id], state = layerNodeState(view, path);
      if (!state || !view) return node;
      const text = state.stale ? workflowRunPanelText.staleProgress(state.stale, state.total) : state.status ?? (state.limited ? workflowRunPanelText.limited : workflowRunPanelText.unchanged);
      return add(node, h('div', { key: 'workflow-run', className: `workflow-run-mark${state.stale ? ' is-stale' : ''}`, role: 'status', 'aria-label': workflowRunPanelText.runStatus(view.ordinal, text, state.reasons.length ? workflowRunPanelText.reasonSuffix(state.reasons.join(workflowRunPanelText.separator)) : '') },
        h('span', {}, workflowRunPanelText.runLine(view.ordinal, text)),
        h('button', { type: 'button', onClick: (event: React.MouseEvent) => { event.stopPropagation(); store.open(view.runId, state.stale ? [] : [path]); } }, workflowRunPanelText.variants)));
    });
  }
  const superseded = supersededOutputs(store.state.facts, area.runRefs);
  if (!superseded.size) return nodes;
  return nodes.map(node => {
    const artifact = node.data.manage?.artifact, stale = artifact && superseded.get(`${artifact.artifactId}@${artifact.version}`);
    if (!stale) return node;
    const text = stale.pending ? workflowRunPanelText.upstreamPending(stale.ordinal) : workflowRunPanelText.upstreamReady(stale.ordinal);
    return add(node, h('div', { key: 'workflow-run', className: 'workflow-run-mark is-stale', role: 'status', 'aria-label': text },
      h('span', {}, text),
      h('button', { type: 'button', onClick: (event: React.MouseEvent) => { event.stopPropagation(); store.open(stale.runId, [stale.instancePath]); } }, workflowRunPanelText.viewAffected)));
  });
}

function StepRow({ controller, view, row, selected, affected, allowed, runnable }: { controller: DesignCanvasController; view: WorkflowRunView; row: WorkflowRunView['nodes'][number]; selected: boolean; affected?: string[]; allowed: boolean; runnable: boolean }) {
  const store = controller.workflowRuns, artifacts = controller.state.artifacts, busy = !!store.state.panel?.busy;
  const name = (ref: { artifactId: string; version: number }): string => artifacts.find(value => value.artifactId === ref.artifactId && value.version === ref.version)?.name ?? ref.artifactId.slice(0, 8);
  return h('li', { className: `workflow-run-step${row.stale ? ' is-stale' : ''}${row.active ? ' is-active' : ''}`, 'aria-label': row.title },
    h('label', { className: 'workflow-run-step-head' },
      h('input', { type: 'checkbox', checked: selected, disabled: !allowed || !runnable || busy, 'aria-label': workflowRunPanelText.selectStep(row.title), onChange: () => store.toggle(row.key) }),
      h('strong', {}, row.title),
      row.stepStatus && h('span', { className: 'workflow-run-chip' }, row.stepStatus),
      row.effects === 'writes_host' && h('span', { className: 'workflow-run-chip' }, workflowRunPanelText.writesHost),
      row.evidence && h('span', { className: 'workflow-run-chip' }, evidenceText[row.evidence]),
    ),
    row.stale && h('p', { className: 'workflow-run-note is-stale' }, workflowRunPanelText.staleReasons(row.staleReasons.join(workflowRunPanelText.separator))),
    affected && h('p', { className: 'workflow-run-note is-affected' }, workflowRunPanelText.affectedReasons(affected.join(workflowRunPanelText.separator))),
    row.supersededBy && h('p', { className: 'workflow-run-note' }, row.supersededBy.pending ? workflowRunPanelText.stepPending(row.supersededBy.ordinal) : workflowRunPanelText.stepReady(row.supersededBy.ordinal)),
    !runnable && h('p', { className: 'workflow-run-note is-limited' }, workflowRunPanelText.cannotRerun(row.limits.join(workflowRunPanelText.separator) || workflowRunPanelText.notRunnable, row.viewable ? workflowRunPanelText.historySuffix : '')),
    row.variants.length > 0 && h('ul', { className: 'workflow-run-variants', 'aria-label': workflowRunPanelText.stepVariants(row.title) }, ...row.variants.map(variant => h('li', { key: `${variant.artifactRef.artifactId}@${variant.artifactRef.version}` },
      h('span', {}, workflowRunPanelText.variantLine(variant.ordinal, name(variant.artifactRef), variant.artifactRef.version)),
      variant.adopted ? h('span', { className: 'workflow-run-chip is-adopted' }, workflowRunPanelText.currentBaseline)
        : h('button', { type: 'button', disabled: busy, 'aria-label': workflowRunPanelText.adoptTitle(variant.ordinal, row.title), onClick: () => void store.adopt(view.runId, row.key, variant.artifactRef) }, workflowRunPanelText.adopt),
    ))),
  );
}

/**
 * Which frozen definition the rerun uses: the source run's own snapshot and bindings, or a re-frozen saved draft /
 * published version whose document roles are bound again here. The service compares the two snapshots.
 */
function RerunDefinition({ store, panel, view, disabled }: { store: WorkflowRunStore; panel: WorkflowRunPanel; view: WorkflowRunView; disabled: boolean }) {
  const redefine = panel.redefine, choices = panel.choices, facts = store.state.facts[panel.runId];
  const value = redefine ? (redefine.source === 'draft' ? 'draft' : `v${redefine.source}`) : 'source';
  const choose = (next: string): void => { void store.redefine(next === 'source' ? undefined : next === 'draft' ? 'draft' : Number(next.slice(1))); };
  const sourceText = facts?.run.snapshot.sourceVersion !== undefined ? workflowRunPanelText.publishedVersion(facts.run.snapshot.sourceVersion) : workflowRunPanelText.draftRevision(facts?.run.snapshot.sourceRevision ?? '?');
  const snapshot = redefine?.snapshot, plan = redefine?.plan;
  return h('section', { 'aria-label': workflowRunPanelText.definition, className: 'workflow-launch-section' },
    h('h4', {}, workflowRunPanelText.definition),
    h('p', { className: 'workflow-run-note' }, workflowRunPanelText.definitionNote),
    h('select', { 'aria-label': workflowRunPanelText.definition, value, disabled, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => choose(event.target.value) },
      h('option', { value: 'source' }, workflowRunPanelText.sourceDefinition(sourceText, facts?.run.snapshot.snapshotId.slice(0, 8) ?? '')),
      h('option', { value: 'draft' }, choices ? workflowRunPanelText.currentDraftRevision(choices.draftRevision) : workflowRunPanelText.currentDraft),
      ...(choices?.versions ?? []).map(version => h('option', { key: version, value: `v${version}` }, workflowRunPanelText.freezeVersion(version)))),
    redefine && h('p', { className: 'workflow-launch-summary', role: 'status' }, redefine.phase === 'freezing' ? (redefine.source === 'draft' ? workflowRunPanelText.freezingDraft : workflowRunPanelText.freezingVersion(redefine.source))
      : redefine.phase === 'failed' ? workflowRunPanelText.freezeFailed(redefine.failure ?? workflowRunPanelText.modifyRefreeze)
        : snapshot && plan ? workflowRunPanelText.snapshotSummary(snapshot.sourceVersion !== undefined ? workflowRunPanelText.frozenVersion(snapshot.sourceVersion) : workflowRunPanelText.frozenDraft(snapshot.sourceRevision), snapshot.snapshotId.slice(0, 8), plan.leaves.length) : ''),
    redefine?.issues.length ? h('ul', { className: 'workflow-run-list', 'aria-label': workflowRunPanelText.preflight }, ...redefine.issues.map((issue, index) => h('li', { key: index }, issue.text))) : null,
    plan && plan.roles.length > 0 && h('div', { 'aria-label': workflowRunPanelText.bindings, role: 'group' },
      h('p', { className: 'workflow-launch-note' }, workflowRunPanelText.bindingsNote),
      ...plan.roles.map(role => {
        const candidates = roleCandidates(role.role, redefine!.scope), blocked = roleBlocker(role, candidates, redefine!.selections[role.key]);
        return h('div', { key: role.key, className: 'workflow-launch-role' },
          h('strong', {}, role.role.title), h('small', {}, role.scopePath.length ? workflowRunPanelText.scope(role.scopeTitle) : ''),
          candidates.length > 1 ? h('select', { 'aria-label': workflowRunPanelText.roleDocument(role.role.title), value: redefine!.selections[role.key] ?? '', disabled, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => store.selectRole(role.key, event.target.value) },
            h('option', { value: '' }, workflowRunPanelText.chooseDocument), ...candidates.map(entry => h('option', { key: entry.entryId, value: entry.entryId }, entry.label)))
            : candidates.length === 1 ? h('span', {}, workflowRunPanelText.usingDocument(candidates[0]!.label)) : null,
          blocked && candidates.length === 0 && h('p', { className: 'workflow-launch-error', role: 'note' }, blocked));
      })),
    redefine && redefine.phase !== 'freezing' && h('button', { type: 'button', disabled, onClick: () => void store.redefine(redefine.source) }, workflowRunPanelText.refreeze),
  );
}

/** The run's steps, variants, constraints and explicit partial rerun. Mounted once; survives layer changes. */
export function WorkflowRunPanelHost({ controller }: { controller: DesignCanvasController }) {
  const store = controller.workflowRuns, runs = useRuns(store);
  useSyncExternalStore(controller.subscribe, controller.snapshot);
  const panel = runs.panel; if (!panel) return null;
  const view = store.view(panel.runId), facts = runs.facts[panel.runId];
  const selected = new Set(panel.selected);
  const preview = panel.preview && panel.previewKey && panel.preview.workflowRunId === panel.runId ? panel.preview : undefined;
  const affected = new Map((preview?.nodes ?? []).filter(node => node.affected).map(node => [pathKey(node.instancePath), node.reasons]));
  const blockers = store.rerunBlockers(), submitting = store.isSubmitting(panel.runId) || panel.busy === 'rerun', gate = view ? store.gate(panel) : undefined;
  const fields = store.fields(panel.runId), current = store.inputs(panel);
  const frozenInputs = (facts?.run.inputs ?? []).map(input => workflowRunPanelText.inputValue(fields.find(field => field.portId === input.portId)?.title ?? input.portId, JSON.stringify(input.value)));
  const staleText = (reasons: string[]): string[] => reasons.map(reason => ({ selected: workflowRunPanelText.selected, upstream_changed: workflowRunPanelText.upstreamChanging, definition_changed: workflowRunPanelText.definitionChanged } as Record<string, string>)[reason] ?? reason);
  // Steps of an edited definition the source run does not have: recomputed as new.
  const known = new Set(view?.nodes.map(row => row.key) ?? []);
  const added = [...affected.keys()].filter(key => !known.has(key)).map(key => panel.redefine?.plan?.instances.find(value => pathKey(value.instancePath) === key)?.titles.slice(1).join(' › ') ?? (JSON.parse(key) as string[]).join(' › '));
  const hasChange = panel.selected.length > 0 || current.changed || !!panel.redefine;
  return h(Dialog, { open: true, onOpenChange: (open: boolean) => { if (!open) store.close(); } },
    h(DialogContent, { title: view ? workflowRunPanelText.title(view.title) : workflowRunPanelText.workflowRun, size: 'lg', closeLabel: workflowRunPanelText.close },
      !view ? h('p', {}, workflowRunPanelText.reading) : h('div', { className: 'workflow-run-panel' },
        h('nav', { className: 'workflow-run-family', 'aria-label': workflowRunPanelText.family }, ...view.family.map(member => h('button', { key: member.runId, type: 'button', 'aria-pressed': member.runId === view.runId, onClick: () => store.showRun(member.runId) }, workflowRunPanelText.runOrdinal(member.ordinal)))),
        h('p', { className: 'workflow-run-summary' }, [
          workflowRunPanelText.runOrdinal(view.ordinal),
          view.sourceOrdinal ? workflowRunPanelText.sourceOrdinal(view.sourceOrdinal) : view.sourceRunId ? workflowRunPanelText.earlierRun : workflowRunPanelText.firstRun,
          view.staleCount ? workflowRunPanelText.staleSteps(view.staleCount) : workflowRunPanelText.noStaleSteps,
        ].join(' · ')),
        frozenInputs.length > 0 && h('p', { className: 'workflow-run-note', 'aria-label': workflowRunPanelText.inputs }, workflowRunPanelText.inputSummary(frozenInputs.join(workflowRunPanelText.separator))),
        facts?.readError && h('p', { className: 'workflow-run-note is-limited', role: 'alert' }, facts.readError),
        view.constraints.length > 0 && h('section', { 'aria-label': workflowRunPanelText.constraints }, h('h4', {}, workflowRunPanelText.constraints), h('ul', { className: 'workflow-run-list' }, ...view.constraints.map(line => h('li', { key: line }, line)))),
        h('section', { 'aria-label': workflowRunPanelText.conditions }, h('h4', {}, workflowRunPanelText.conditions),
          gate!.allowed ? h('p', {}, panel.redefine ? workflowRunPanelText.redefinedNote : workflowRunPanelText.rerunNote)
            : h('div', { className: 'workflow-run-note is-limited', role: 'note' }, h('strong', {}, workflowRunPanelText.limited), h('ul', { className: 'workflow-run-list' }, ...gate!.limits.map(limit => h('li', { key: limit }, limit))), view.historyViewable && h('p', {}, workflowRunPanelText.historyNote))),
        h('ul', { className: 'workflow-run-steps', 'aria-label': workflowRunPanelText.steps }, ...view.nodes.map(row => h(StepRow, { key: row.key, controller, view, row, selected: selected.has(row.key), ...(affected.has(row.key) ? { affected: staleText(affected.get(row.key)!) } : {}), allowed: gate!.allowed, runnable: store.stepRunnable(panel, row) }))),
        !view.successor && h(RerunDefinition, { store, panel, view, disabled: !!panel.busy || submitting }),
        fields.length > 0 && h('section', { 'aria-label': workflowRunPanelText.rerunInputs, className: 'workflow-launch-section' },
          h('h4', {}, workflowRunPanelText.rerunInputs),
          h('p', { className: 'workflow-run-note' }, workflowRunPanelText.inputsNote),
          ...fields.map(field => h(Field, { key: field.portId, field, value: panel.values?.[field.portId] ?? field.initial, error: current.errors[field.portId], disabled: !!panel.busy || submitting || !gate!.allowed, change: value => store.setValue(field.portId, value) }))),
        preview && h('p', { className: 'workflow-run-note is-affected', role: 'status' }, workflowRunPanelText.preview(preview.affectedInstancePaths.length)),
        preview && added.length > 0 && h('p', { className: 'workflow-run-note is-affected', 'aria-label': workflowRunPanelText.addedSteps }, workflowRunPanelText.addedSummary(added.join(workflowRunPanelText.separator))),
        hasChange && blockers.length > 0 && !submitting && h('ul', { className: 'workflow-run-list', 'aria-label': workflowRunPanelText.blocked }, ...blockers.map(blocker => h('li', { key: blocker }, blocker))),
        panel.message && h('p', { className: 'workflow-run-message', role: 'status' }, panel.message),
        h('footer', { className: 'workflow-run-actions' },
          h('button', { type: 'button', disabled: !!panel.busy, onClick: () => void store.refreshPanel() }, panel.busy === 'refresh' ? workflowRunPanelText.refreshing : workflowRunPanelText.refresh),
          h('button', { type: 'button', disabled: !hasChange || !gate!.allowed || !!panel.busy || panel.redefine?.phase === 'freezing', onClick: () => void store.preview() }, panel.busy === 'preview' ? workflowRunPanelText.previewing : workflowRunPanelText.previewAffected),
          h('button', { type: 'button', className: 'is-primary', disabled: blockers.length > 0 || submitting, onClick: () => void store.rerun() }, submitting ? workflowRunPanelText.submitting : panel.selected.length ? workflowRunPanelText.rerunSelected : panel.redefine ? workflowRunPanelText.rerunDefinition : workflowRunPanelText.rerunInputsAction),
        ),
      )));
}
