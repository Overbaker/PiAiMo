// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { taskDetailsText } from './task-details.text.js';
import { createElement as h, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Conversation, Message, Run, RunDiagnostics } from '@aimo/contracts/web';
import type { DesignCanvasController } from './controller.js';
import { projectTasks, type ProjectedTask } from './task-projection.js';
import { VisualObligationCard, taskMessages } from './visual-obligation.js';

export function TaskDetails({ controller, task, defaultOpen = false }: { controller: DesignCanvasController; task: ProjectedTask; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen), [conversation, setConversation] = useState<Conversation>(), [diagnostics, setDiagnostics] = useState<RunDiagnostics>();
  const [loading, setLoading] = useState(false), [error, setError] = useState('');
  const epoch = useRef(0), scroll = useRef(0), body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const current = ++epoch.current; setLoading(true); setError('');
    void Promise.allSettled([
      controller.api.request<Conversation>('getConversation', { params: { id: task.run.conversationId } }),
      controller.api.request<RunDiagnostics>('getRunDiagnostics', { params: { id: task.run.runId } }),
    ]).then(([history, detail]) => {
      if (current !== epoch.current) return;
      if (history.status === 'fulfilled') setConversation(history.value); else setError(taskDetailsText.historyFailed);
      if (detail.status === 'fulfilled') setDiagnostics(detail.value);
    }).finally(() => { if (current === epoch.current) setLoading(false); });
    return () => { epoch.current++; };
  }, [open, task.run.runId, task.run.revision, controller]);
  useLayoutEffect(() => { if (body.current) body.current.scrollTop = scroll.current; }, [conversation, diagnostics, open]);
  const messages = taskMessages(conversation?.messages, task.run.runId);
  const stepMessages = task.step ? messages.filter(message => message.stepId === task.step!.stepId) : messages;
  const explanations = (stepMessages.some(message => message.role === 'assistant' && !message.taskPlan) ? stepMessages : messages).filter(message => message.role === 'assistant' && !message.taskPlan && message.text.trim());
  const delivered = task.run.deliverableRefs ?? [];
  const deliveredKeys = new Set(delivered.map(ref => `${ref.artifactId}:${ref.version}`));
  const processRefs = task.run.artifactRefs.filter(ref => !deliveredKeys.has(`${ref.artifactId}:${ref.version}`));
  const artifactButton = (ref: { artifactId: string; version: number }, prefix = '') => {
    const artifact = controller.snapshot().artifacts.find(value => value.artifactId === ref.artifactId && value.version === ref.version);
    return h('button', { key: `${prefix}${ref.artifactId}:${ref.version}`, disabled: !artifact, onClick: () => artifact && controller.integration.inspectArtifact?.(artifact) }, taskDetailsText.artifactLabel(prefix, artifact?.name ?? taskDetailsText.fileUnavailable, ref.version));
  };
  const messageRow = (message: Message) => h('article', { key: message.messageId, className: `design-raw-message is-${message.role}` }, h('strong', {}, message.role === 'user' ? taskDetailsText.request : message.role === 'assistant' ? taskDetailsText.aimo : taskDetailsText.toolLabel(message.tool?.name ?? taskDetailsText.execution)), h('pre', {}, message.text || (message.tool ? message.tool.status : '')));
  return h('details', { className: 'design-task-details', open, onToggle: (event: React.SyntheticEvent<HTMLDetailsElement>) => setOpen(event.currentTarget.open) },
    h('summary', {}, taskDetailsText.summary),
    open && h('div', { className: 'design-task-details-body', ref: body, onScroll: (event: React.UIEvent<HTMLDivElement>) => { scroll.current = event.currentTarget.scrollTop; } },
      loading && h('p', { role: 'status' }, taskDetailsText.loading), error && h('p', { role: 'alert' }, error),
      h('section', {}, h('h4', {}, taskDetailsText.deliverables(delivered.length)), delivered.length ? h('div', { className: 'design-result-links' }, ...delivered.map(ref => artifactButton(ref))) : h('p', {}, task.run.phase === 'terminal' ? taskDetailsText.noVisualDeliverables : taskDetailsText.notDelivered)),
      h('section', {}, h('h4', {}, taskDetailsText.fullExplanation), explanations.length ? explanations.map(message => message.visualObligation ? h(VisualObligationCard, { key: message.messageId, obligation: message.visualObligation, runId: task.run.runId }) : h('pre', { key: message.messageId, className: 'design-written-delivery' }, message.text)) : h('p', {}, taskDetailsText.noExplanation)),
      processRefs.length > 0 && h('details', {}, h('summary', {}, taskDetailsText.process(processRefs.length)), h('div', { className: 'design-process-links' }, ...processRefs.map(ref => artifactButton(ref, taskDetailsText.processPrefix)))),
      h('details', {}, h('summary', {}, taskDetailsText.rawConversation(messages.length)), h('div', { className: 'design-raw-conversation' }, ...messages.map(messageRow))),
      h('details', {}, h('summary', {}, taskDetailsText.executionDetails(task.run.executionSummaries.length)),
        ...task.run.executionSummaries.map(execution => h('article', { key: execution.executionId, className: 'design-execution-row' }, h('strong', {}, execution.outcome === 'succeeded' ? taskDetailsText.executionSucceeded : execution.outcome === 'unknown' ? taskDetailsText.resultUnknown : execution.outcome === 'cancelled' ? taskDetailsText.executionCancelled : taskDetailsText.executionIncomplete), h('span', {}, taskDetailsText.executionLine(execution.dispatchState, execution.resultCompleteness, execution.artifactRefs.length)), execution.error && h('p', {}, execution.error.message))),
        diagnostics && h('dl', { className: 'design-diagnostics' }, h('dt', {}, taskDetailsText.modelTurns), h('dd', {}, String(diagnostics.metrics.modelTurns ?? 0)), h('dt', {}, taskDetailsText.invalidToolCalls), h('dd', {}, String(diagnostics.metrics.invalidToolCalls ?? 0))),
      ),
    ),
  );
}

/** Live step checklist for a selected task card: one row per ledger step, status as reported by the run. */
export function TaskStepList({ run }: { run: Run }) {
  const steps = projectTasks([run]).filter(task => task.step);
  if (!steps.length) return null;
  const done = steps.filter(task => task.step!.status === 'completed').length;
  return h('section', { className: 'selection-panel-section', 'aria-label': taskDetailsText.progress },
    h('h3', {}, taskDetailsText.progressCount(done, steps.length)),
    h('ol', { className: 'stitch-rationale-list design-task-steps' }, ...steps.map(task => h('li', { key: task.key, className: `is-${task.step!.status}`, 'data-task-status': task.step!.status },
      h('span', { className: `step-status-bullet is-${task.step!.status}`, 'aria-hidden': true }),
      h('span', { className: 'design-task-step-title', title: task.detail ?? task.title }, task.title),
      h('small', {}, task.status)))),
  );
}
