// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createElement as h, useEffect, useState } from 'react';
import type { DesignVerificationEvidence, ExecutionResult } from '@aimo/contracts/web';
import type { ApiClient } from '../api.js';
export function DesignEvidenceDetail({ api, projectId, evidenceRef, close, onEvidence }: { api: ApiClient; projectId: string; evidenceRef: string; close(): void; onEvidence(ref: string): void }) {
  const [result, setResult] = useState<ExecutionResult>(), [evidence, setEvidence] = useState<DesignVerificationEvidence>(), [error, setError] = useState<string>();
  useEffect(() => {
    const abort = new AbortController(); setResult(undefined); setEvidence(undefined); setError(undefined);
    void (async () => {
      const source = await api.request<DesignVerificationEvidence>('getDesignEvidence', { params: { id: projectId }, query: { ref: evidenceRef }, signal: abort.signal });
      if (source.reference !== evidenceRef) throw new Error('证据身份不一致');
      if (!abort.signal.aborted) setEvidence(source);
      if (source.executionId) {
        const value = await api.request<ExecutionResult>('getExecutionResult', { params: { id: source.executionId }, signal: abort.signal });
        if (!abort.signal.aborted) setResult(value);
      }
    })().catch(reason => { if (!abort.signal.aborted) setError(reason instanceof Error ? reason.message : '证据读取失败'); });
    return () => abort.abort();
  }, [api, projectId, evidenceRef]);
  const review = evidence?.review, human = evidence?.humanReview;
  return h('section', { className: 'selection-panel-section', 'aria-label': '条件证据详情' }, h('h3', {}, '条件证据'), h('p', {}, evidenceRef), h('button', { type: 'button', onClick: close }, '返回条件'),
    error ? h('p', { role: 'alert' }, error) : !evidence ? h('p', {}, '读取证据中…') : h('div', {},
      human && h('section', {}, h('h4', {}, '人工审查签认（非自动测量）'), h('p', {}, human.prompt), h('p', {}, `签认：${human.decision === 'pass' ? '通过' : '需修正'} · ${human.acceptedAt}`), h('p', {}, `已授权答复者：${human.principalId}`), h('p', {}, `绑定条件：${human.binding.criterionId} · 定义 ${human.binding.definitionDigest}`), h('p', {}, `绑定目标：${human.binding.targets.map(target => `${target.resourceId}@${target.version}${target.anchorId ? ` / ${target.anchorId}` : ''}`).join('、')}`), h('p', {}, `答复回执：${human.runId} / ${human.inputRequestId} / ${human.questionId}`)),
      review && h('section', {}, h('h4', {}, '视觉审查（非数值测量）'), h('p', {}, review.observation), h('p', {}, `审查：${{ pass: '通过', revise: '需修正', blocked: '受阻' }[review.decision]} · ${review.observedAt}`), ...review.differences.map((difference, index) => h('p', { key: index }, difference)), review.nextAction && h('p', {}, `下一步：${review.nextAction}`)),
      ...evidence.artifactRefs.map(ref => h('button', { key: `${ref.artifactId}@${ref.version}`, type: 'button', onClick: () => onEvidence(`${ref.artifactId}@${ref.version}`) }, `查看固定版本 ${ref.artifactId}@${ref.version}`)),
      result && h('div', {}, h('p', {}, result.report?.summary ?? '暂无执行报告'), h('p', {}, `来源：${result.sourceEvidence}`), h('details', {}, h('summary', {}, '执行回执与测量原文'), h('pre', { style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, JSON.stringify(result, null, 2))))));
}
