// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { ApiFailure } from '../api.js';
import { actionErrorCopy } from './error-copy.js';
import { durableWorkersText } from './durable-workers.text.js';
import { createElement as h, useEffect, useState } from 'react';
import type { DesignCanvasController } from './controller.js';

import type { DurableWorkerTaskView } from '@aimo/contracts/web';
import type { ApiClient } from '../api.js';

export function readWorkerTasks(api: ApiClient, conversationId: string, signal?: AbortSignal): Promise<DurableWorkerTaskView> {
  return api.request('getConversationWorkerTasks', { params: { id: conversationId }, signal });
}
export function DurableWorkerTasks({ controller, conversationId, runId }: { controller: DesignCanvasController; conversationId: string; runId: string }) {
  const [view, setView] = useState<DurableWorkerTaskView>(), [error, setError] = useState('');
  useEffect(() => {
    const abort = new AbortController(); let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try { const next = await readWorkerTasks(controller.api, conversationId, abort.signal); if (!abort.signal.aborted) { setView(next); setError(''); } } catch (error) { if (!abort.signal.aborted) setError(error instanceof ApiFailure ? actionErrorCopy(error).line : durableWorkersText.readFailed); }
      if (!abort.signal.aborted) timer = setTimeout(() => { void refresh(); }, 2000);
    };
    void refresh(); return () => { abort.abort(); clearTimeout(timer); };
  }, [controller, conversationId, runId]);
  const stop = async (id: number) => {
    try { await controller.api.request('controlWorker', { params: { id: runId }, body: { action: 'cancel', taskIds: [String(id)] } }); setView(await readWorkerTasks(controller.api, conversationId)); }
    catch (error) { setError(error instanceof ApiFailure ? actionErrorCopy(error).line : durableWorkersText.stopFailed); }
  };
  const tasks = view?.tasks.filter(task => task.runId === runId) ?? [], results = Object.entries(view?.results ?? {}).filter(([, result]) => result.runId === runId);
  if (!tasks.length && !results.length && !error) return null;
  return h('div', { className: 'task-card-packages card-detail', 'data-testid': 'durable-worker-tasks' },
    error && h('p', { role: 'status' }, error),
    ...tasks.map(task => h('div', { key: task.id }, h('span', {}, task.kind === 'aimo.worker_supervisor' ? durableWorkersText.subtaskGroup : task.purpose ?? durableWorkersText.subtask),
      h('small', {}, task.abortRequested ? durableWorkersText.stopping : task.state.phase === 'queue' || task.state.phase === 'dependencies' ? durableWorkersText.queued : durableWorkersText.running),
      !task.abortRequested && h('button', { type: 'button', onClick: () => { void stop(task.id); } }, durableWorkersText.stop))),
    ...results.map(([id, result]) => h('div', { key: 'result-' + id }, result.purpose ?? durableWorkersText.subtask, h('small', { title: result.reason }, result.state === 'completed' ? durableWorkersText.completed : result.state === 'aborted' ? durableWorkersText.stopped : durableWorkersText.failed))),
  );
}
