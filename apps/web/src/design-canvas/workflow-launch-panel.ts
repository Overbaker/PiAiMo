// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { workflowLaunchPanelText } from './workflow-launch-panel.text.js';
import { createElement as h, useSyncExternalStore } from 'react';
import type { CanvasPlacement, CanvasTaskArea } from '@aimo/contracts/web';
import type { DesignCanvasController } from './controller.js';
import type { ContextMenuItem } from './context-menu.js';
import { Dialog, DialogContent } from '../ui/dialog.js';
import { WorkflowValidation } from './workflow-validation.js';
import { workflowMatchUrl } from './workflow-search.js';
import { roleBlocker, roleCandidates, schemaText, type LaunchField } from './workflow-launch-model.js';
import { WorkflowLaunchStore } from './workflow-launch-store.js';

const stores = new WeakMap<DesignCanvasController, WorkflowLaunchStore>();
/** One launch store per canvas controller; it reads the controller's areas and writes through its edit queue. */
export function workflowLaunchStore(controller: DesignCanvasController): WorkflowLaunchStore {
  let store = stores.get(controller);
  if (!store) {
    store = new WorkflowLaunchStore({
      api: controller.api, get state() { return controller.state; }, principalId: controller.api.session?.principal.principalId,
      workflow: id => controller.workflow(id), ensureDiscussion: id => controller.ensureDiscussion(id), threadOf: id => controller.threadOf(id), acceptScope: (areaId, scope) => controller.acceptScope(areaId, scope),
      edit: (areaId, mutate) => controller.edit(areaId, mutate), requestRunRefresh: () => controller.requestRunRefresh(),
    });
    stores.set(controller, store);
  }
  return store;
}

/**
 * Context-menu entry on a workflow card. A draft card freezes the saved draft; a version-pinned card freezes and runs
 * exactly its published version (the version itself stays read-only history).
 */
export function workflowLaunchMenuItems(controller: DesignCanvasController, area: CanvasTaskArea | undefined, placement: CanvasPlacement | undefined): ContextMenuItem[] {
  const ref = placement?.resourceRef;
  if (!area || ref?.kind !== 'workflow') return [];
  const version = ref.version;
  return [{ id: 'workflow-launch', label: version === undefined ? workflowLaunchPanelText.freezeMenu : workflowLaunchPanelText.runVersion(version), action: () => void workflowLaunchStore(controller).open(ref.resourceId, area.areaId, version) }];
}

/** The workflow layer's entry: freezes the saved draft shown in this layer. */
export function WorkflowLaunchButton({ controller, workflowId, disabled }: { controller: DesignCanvasController; workflowId: string; disabled?: boolean }) {
  return h('button', { type: 'button', disabled, title: workflowLaunchPanelText.freezeHint, onClick: () => { const areaId = controller.active?.areaId; if (areaId) void workflowLaunchStore(controller).open(workflowId, areaId); } }, workflowLaunchPanelText.freezeRun);
}

export function Field({ field, value, error, disabled, change }: { field: LaunchField; value: string | boolean | undefined; error?: string; disabled: boolean; change(value: string | boolean): void }) {
  const label = workflowLaunchPanelText.fieldLabel(field.title, field.required ? workflowLaunchPanelText.requiredSuffix : '');
  const input = field.kind === 'boolean'
    ? h('input', { type: 'checkbox', 'aria-label': field.title, checked: value === true, disabled, onChange: (event: React.ChangeEvent<HTMLInputElement>) => change(event.target.checked) })
    : field.kind === 'json'
      ? h('textarea', { 'aria-label': field.title, rows: 3, value: typeof value === 'string' ? value : '', disabled, placeholder: workflowLaunchPanelText.jsonPlaceholder, onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => change(event.target.value) })
      : h('input', { 'aria-label': field.title, type: field.kind === 'string' ? 'text' : 'number', step: field.kind === 'integer' ? 1 : 'any', value: typeof value === 'string' ? value : '', disabled, 'aria-invalid': !!error, onChange: (event: React.ChangeEvent<HTMLInputElement>) => change(event.target.value) });
  return h('label', { className: 'workflow-launch-field' },
    h('span', {}, label, h('small', {}, schemaText(field.schema))),
    input,
    error && h('small', { className: 'workflow-launch-error', role: 'alert' }, error));
}

/** Freeze → inputs → document bindings → one accepted run. Mounted once; survives layer changes. */
export function WorkflowLaunchPanelHost({ controller }: { controller: DesignCanvasController }) {
  const store = workflowLaunchStore(controller), { panel } = useSyncExternalStore(store.subscribe, store.snapshot);
  useSyncExternalStore(controller.subscribe, controller.snapshot);
  if (!panel) return null;
  const submitting = panel.phase === 'submitting' || store.isSubmitting(panel.areaId, panel.workflowId, panel.version);
  const busy = submitting || panel.phase === 'freezing';
  const errors = store.fieldErrors(), blockers = store.blockers();
  const locate = (instancePath: string[]): void => {
    const placement = controller.state.areas.find(area => area.areaId === panel.areaId)?.placements.find(value => value.resourceRef.kind === 'workflow' && value.resourceRef.resourceId === panel.workflowId && value.resourceRef.version === panel.version);
    if (placement && controller.active?.areaId !== panel.areaId) controller.selectArea(panel.areaId);
    history.pushState(null, '', workflowMatchUrl(location.href, controller.state, { root: { workflowId: panel.workflowId, title: panel.title, ...(panel.version !== undefined ? { version: panel.version } : {}), ...(placement ? { placementId: placement.placementId } : {}) }, instancePath, title: instancePath.at(-1) ?? '', breadcrumbs: [] }));
    window.dispatchEvent(new PopStateEvent('popstate'));
    store.close();
  };
  const titleOf = (path: string[]): string => panel.plan?.instances.find(value => JSON.stringify(value.instancePath) === JSON.stringify(path))?.titles.slice(1).join(' › ')
    ?? (panel.snapshot?.nodes ?? []).find(node => node.instanceId === path[0])?.title ?? path.join(' › ');
  const plan = panel.plan, snapshot = panel.snapshot;
  return h(Dialog, { open: true, onOpenChange: (open: boolean) => { if (!open) store.close(); } },
    h(DialogContent, { title: workflowLaunchPanelText.panelTitle(panel.version === undefined ? workflowLaunchPanelText.freezeRun : workflowLaunchPanelText.runPublished, panel.title), size: 'lg', closeLabel: workflowLaunchPanelText.close },
      h('div', { className: 'workflow-launch-panel' },
        h('p', { className: 'workflow-launch-summary', role: 'status' }, panel.phase === 'freezing' ? (panel.version === undefined ? workflowLaunchPanelText.freezingDraft : workflowLaunchPanelText.freezingVersion(panel.version))
          : snapshot && plan ? workflowLaunchPanelText.snapshotSummary(snapshot.sourceVersion !== undefined ? workflowLaunchPanelText.frozenVersion(snapshot.sourceVersion) : workflowLaunchPanelText.frozenDraft(snapshot.sourceRevision), snapshot.snapshotId.slice(0, 8), plan.leaves.length) : workflowLaunchPanelText.notFrozen),
        h('p', { className: 'workflow-launch-note' }, panel.version === undefined ? workflowLaunchPanelText.draftNote : workflowLaunchPanelText.versionNote),
        panel.unconfirmed && h('p', { className: 'workflow-launch-note is-pending', role: 'note' }, workflowLaunchPanelText.unconfirmed),
        panel.failure && h(WorkflowValidation, {
          validation: { status: 'failure', code: panel.failure.code, message: panel.failure.text },
          nodes: snapshot?.nodes ?? [],
          located: panel.failure.paths.map(path => ({ instancePath: path, title: titleOf(path) })),
          onLocatePath: locate,
        }),
        panel.issues.length > 0 && h('section', { 'aria-label': workflowLaunchPanelText.preflight, className: 'workflow-launch-section' },
          h('h4', {}, workflowLaunchPanelText.preflight),
          h('ul', { className: 'workflow-run-list' }, ...panel.issues.map((issue, index) => h('li', { key: index },
            h('span', {}, issue.text),
            issue.instancePath && h('button', { type: 'button', className: 'workflow-launch-locate', 'aria-label': workflowLaunchPanelText.locateTitle(issue.title ?? issue.instancePath.join('/')), onClick: () => locate(issue.instancePath!) }, workflowLaunchPanelText.locate))))),
        panel.fields.length > 0 && h('section', { 'aria-label': workflowLaunchPanelText.inputs, className: 'workflow-launch-section' },
          h('h4', {}, workflowLaunchPanelText.inputs),
          ...panel.fields.map(field => h(Field, { key: field.portId, field, value: panel.values[field.portId], error: errors[field.portId], disabled: busy || panel.phase === 'accepted' || !!panel.unconfirmed, change: value => store.setValue(field.portId, value) }))),
        plan && plan.roles.length > 0 && h('section', { 'aria-label': workflowLaunchPanelText.bindings, className: 'workflow-launch-section' },
          h('h4', {}, workflowLaunchPanelText.bindings),
          h('p', { className: 'workflow-launch-note' }, workflowLaunchPanelText.bindingsNote),
          ...plan.roles.map(role => {
            const candidates = roleCandidates(role.role, panel.scope), blocked = roleBlocker(role, candidates, panel.selections[role.key]);
            return h('div', { key: role.key, className: 'workflow-launch-role' },
              h('strong', {}, role.role.title), h('small', {}, role.scopePath.length ? workflowLaunchPanelText.scope(role.scopeTitle) : ''),
              candidates.length > 1 ? h('select', { 'aria-label': workflowLaunchPanelText.roleDocument(role.role.title), value: panel.selections[role.key] ?? '', disabled: busy || !!panel.unconfirmed, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => store.select(role.key, event.target.value) },
                h('option', { value: '' }, workflowLaunchPanelText.chooseDocument), ...candidates.map(entry => h('option', { key: entry.entryId, value: entry.entryId }, entry.label)))
                : candidates.length === 1 ? h('span', {}, workflowLaunchPanelText.usingDocument(candidates[0]!.label)) : null,
              blocked && candidates.length === 0 && h('p', { className: 'workflow-launch-error', role: 'note' }, blocked));
          })),
        !submitting && panel.phase === 'ready' && blockers.length > 0 && h('ul', { className: 'workflow-run-list', 'aria-label': workflowLaunchPanelText.blocked }, ...blockers.map(blocker => h('li', { key: blocker }, blocker))),
        panel.message && h('p', { className: 'workflow-run-message', role: 'status' }, panel.message),
        panel.attachError && h('p', { className: 'workflow-launch-error', role: 'alert' }, panel.attachError),
        h('footer', { className: 'workflow-run-actions' },
          panel.phase !== 'accepted' && h('button', { type: 'button', disabled: busy, onClick: () => void store.refreeze() }, workflowLaunchPanelText.refreeze),
          panel.phase === 'accepted' && panel.runId && panel.attachError && h('button', { type: 'button', onClick: () => void store.attach(panel.workflowId, panel.areaId, panel.runId!, panel.version) }, workflowLaunchPanelText.attach),
          panel.phase === 'accepted' && panel.runId && h('button', { type: 'button', onClick: () => { const runId = panel.runId!; store.close(); controller.workflowRuns.open(runId); } }, workflowLaunchPanelText.viewRun),
          panel.phase === 'accepted'
            ? h('button', { type: 'button', className: 'is-primary', onClick: () => store.close() }, workflowLaunchPanelText.done)
            : h('button', { type: 'button', className: 'is-primary', disabled: submitting || panel.phase === 'freezing' || blockers.length > 0, onClick: () => void store.submit() }, submitting ? workflowLaunchPanelText.submitting : panel.unconfirmed ? workflowLaunchPanelText.checkSubmit : workflowLaunchPanelText.submit),
        ),
      )));
}
