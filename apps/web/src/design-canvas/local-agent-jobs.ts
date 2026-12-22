// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createElement as h, useEffect, useRef, useState } from 'react';
import type { DownloadTicket, LocalAgentJob, LocalAgentJobList, LocalAgentOutput, Run } from '@aimo/contracts/web';
import { safeTicketUrl, type ApiClient } from '../api.js';
import { useLiveRefresh } from './live-refresh.js';

export function LocalAgentJobView({ job, cancelling, onCancel, onOutput }: { job: LocalAgentJob; cancelling?: boolean; onCancel(): void; onOutput?(output: LocalAgentOutput): void }) {
  const phase = { accepted: '已受理', running: '运行中', waiting_input: '等待输入', cancelling: '正在取消', terminal: '已结束' }[job.phase];
  const outcome = job.outcome && { succeeded: '执行完成', failed: '执行失败', cancelled: '已取消', interrupted: '执行中断', unknown: '结果未知' }[job.outcome];
  return h('article', { 'data-local-agent-job': job.jobId },
    h('strong', {}, `本地工具 · ${outcome ?? phase}`),
    h('p', {}, `设备 ${job.deviceId} · 目录 ${job.workspaceId} · 执行器 ${job.runtimeVersion}`),
    h('p', {}, `云端任务 ${job.parentRunId} · 工具调用 ${job.jobId}`),
    job.summary && h('p', {}, job.summary), job.error && h('p', { role: 'alert' }, job.error),
    job.outcome === 'succeeded' && h('p', {}, '执行完成不代表设计条件满足；条件状态由验证证据决定。'),
    ...job.outputs.map(output => h('div', { key: output.relativePath }, h('span', {}, `${output.relativePath} · ${output.size} 字节 · ${output.artifactRef ? `项目成果 ${output.artifactRef.artifactId}@${output.artifactRef.version}` : '仅设备保存'}`), h('code', {}, output.sha256), output.artifactRef && onOutput && h('button', { type: 'button', onClick: () => onOutput(output) }, '下载固定版本成果'))),
    h('details', {}, h('summary', {}, '执行回执'), h('p', {}, `冻结范围 ${job.scopeDigest} · 事件 ${job.eventSequence} · 修订 ${job.revision}`)),
    job.phase !== 'terminal' && h('button', { type: 'button', disabled: cancelling || job.phase === 'cancelling', onClick: onCancel }, cancelling || job.phase === 'cancelling' ? '取消请求待确认' : '取消本地工具调用'));
}
export function LocalAgentJobs({ api, run }: { api: ApiClient; run: Run }) {
  const [jobs, setJobs] = useState<LocalAgentJob[]>([]), [error, setError] = useState(''), [cancelling, setCancelling] = useState<string>();
  const generation = useRef(0), requests = useRef(new Map<string, string>());
  const refresh = async () => {
    const current = ++generation.current;
    try {
      const list = await api.request<LocalAgentJobList>('listLocalAgentJobs', { params: { id: run.runId } });
      if (current !== generation.current) return;
      if (list.jobs.some(job => job.parentRunId !== run.runId)) throw new Error('本地工具调用归属不一致');
      setJobs(previous => list.jobs.map(job => { const prior = previous.find(value => value.jobId === job.jobId); return prior && prior.revision > job.revision ? prior : job; })); setError('');
    } catch (reason) { if (current === generation.current) setError(reason instanceof Error ? reason.message : '状态未确认'); }
  };
  useEffect(() => { void refresh(); return () => { generation.current++; }; }, [api, run.runId]);
  useLiveRefresh(refresh, run.phase !== 'terminal' || jobs.some(job => job.phase !== 'terminal'));
  const cancel = async (job: LocalAgentJob) => {
    if (cancelling) return; setCancelling(job.jobId);
    const requestId = requests.current.get(job.jobId) ?? crypto.randomUUID(); requests.current.set(job.jobId, requestId);
    try { await api.request('localAgentAction', { params: { id: run.runId }, body: { requestId, action: 'cancel', jobId: job.jobId } }); await refresh(); }
    catch (reason) { setError(`${reason instanceof Error ? reason.message : '取消状态未确认'}；重试将核查同一请求。`); }
    finally { setCancelling(undefined); }
  };
  const download = async (output: LocalAgentOutput) => {
    if (!output.artifactRef) return;
    try {
      const ticket = await api.request<DownloadTicket>('createDownloadTicket', { params: { id: output.artifactRef.artifactId }, body: { version: output.artifactRef.version, purpose: 'download' } });
      const link = document.createElement('a'); link.href = safeTicketUrl(ticket.downloadUrl); link.download = output.relativePath.split('/').pop() ?? 'result'; link.rel = 'noopener'; document.body.append(link); link.click(); link.remove();
    } catch (reason) { setError(reason instanceof Error ? reason.message : '成果读取失败'); }
  };
  if (!jobs.length && run.frozenInput.executionContext?.location !== 'connector') return null;
  return h('section', { className: 'design-local-agent-jobs', 'aria-label': '本地工具调用' },
    h('p', {}, '对话由云端持续管理；设备断连时保留任务与回执，重连后核查原调用。'),
    run.frozenInput.executionContext && h('p', {}, `已受理范围：${run.frozenInput.executionContext.deviceId ?? '云端'} · ${run.frozenInput.executionContext.workspaceId ?? '项目目录'} · 授权 r${run.frozenInput.executionContext.grantRevision ?? '—'} · MCP ${(run.frozenInput.executionContext.mcpServerIds ?? []).join('、') || '未选择'}`),
    !jobs.length && h('p', {}, '本地工具范围已绑定；尚无已登记工具调用。'), error && h('p', { role: 'alert' }, `本地状态未确认：${error}`),
    ...jobs.map(job => h(LocalAgentJobView, { key: job.jobId, job, cancelling: cancelling === job.jobId, onCancel: () => void cancel(job), onOutput: output => void download(output) })));
}
