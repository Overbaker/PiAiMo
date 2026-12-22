// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { projectRuntimeControlText } from './project-runtime-control.text.js';
import { createElement as h, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Dialog, DialogContent } from '../ui/dialog.js';
import { Button } from '../ui/button.js';
import type { DesignCanvasController } from './controller.js';
import { ProjectRuntimeController, type ProjectRuntimeState } from './project-runtime-state.js';

export function runtimeLabel(runtime: ProjectRuntimeState['defaultRuntime']): string {
  return runtime === 'durable-1' ? projectRuntimeControlText.durable : runtime === 'legacy-0.85' ? projectRuntimeControlText.legacy : projectRuntimeControlText.reading;
}

export function ProjectRuntimePanel({ state, controller }: { state: ProjectRuntimeState; controller: ProjectRuntimeController }) {
  return h('section', { className: 'space-y-3', 'aria-label': projectRuntimeControlText.projectRuntime },
    h('p', {}, projectRuntimeControlText.currentDefault(runtimeLabel(state.defaultRuntime))),
    h('p', { className: 'text-muted-foreground' }, projectRuntimeControlText.switchNote),
    !state.canManageRuntime && h('p', {}, projectRuntimeControlText.adminOnly),
    state.canManageRuntime && h('div', { className: 'flex gap-2' },
      h(Button, { disabled: state.busy, onClick: () => { void controller.preview(); } }, projectRuntimeControlText.switchDurable)),
    state.plan && h('div', { className: 'space-y-3', role: 'status' },
      h('p', {}, projectRuntimeControlText.previewCounts(state.plan.conversationIds.length, state.plan.runIds.length)),
      h('p', { className: 'text-muted-foreground' }, projectRuntimeControlText.previewNote),
      h(Button, { variant: 'default', disabled: state.busy || !state.canManageRuntime, onClick: () => { void controller.confirm(); } }, projectRuntimeControlText.confirm)),
    state.busy && h('p', { role: 'status' }, projectRuntimeControlText.processing),
    state.error && h('p', { role: 'alert' }, state.error));
}

export function ProjectRuntimeControl({ controller }: { controller: DesignCanvasController }) {
  const canvas = useSyncExternalStore(controller.subscribe, controller.snapshot, controller.snapshot);
  const runtime = useMemo(() => new ProjectRuntimeController(controller.api, controller.state.projectId, () => controller.load()), [controller]);
  const state = useSyncExternalStore(runtime.subscribe, runtime.snapshot, runtime.snapshot);
  const [open, setOpen] = useState(false);
  useEffect(() => { if (canvas.project) runtime.accept(canvas.project); }, [runtime, canvas.project]);
  useEffect(() => () => runtime.dispose(), [runtime]);
  return h(Dialog, { open, onOpenChange: setOpen },
    h('button', { type: 'button', className: 'toolbar-btn', 'aria-haspopup': 'dialog', onClick: () => { setOpen(true); void runtime.refresh(); } }, projectRuntimeControlText.runtimeLabel(runtimeLabel(state.defaultRuntime))),
    open && h(DialogContent, { title: projectRuntimeControlText.runtime, size: 'sm' }, h(ProjectRuntimePanel, { state, controller: runtime })));
}
