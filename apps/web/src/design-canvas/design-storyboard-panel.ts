// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import React, { createElement as h, useEffect, useState } from 'react';
import type { DesignStoryboardChapter, DesignStoryboardProjection, DesignVerificationProjection } from '@aimo/contracts/web';
import type { ApiClient } from '../api.js';
export type StoryboardEdit = Pick<DesignStoryboardChapter, 'chapterId' | 'caption' | 'status'>;
export function reorderStory(draft: StoryboardEdit[], index: number, delta: number): StoryboardEdit[] {
  const target = index + delta; if (target < 0 || target >= draft.length) return draft;
  const next = [...draft]; [next[index], next[target]] = [next[target]!, next[index]!]; return next;
}
/** Drafts live above drawer visibility; close/reopen and current projection refresh do not discard edits. */
export function DesignStoryboardPanel({ api, projectId, projection, reconciled = true, onCriterion, onEvidence, save }: { api: ApiClient; projectId: string; projection?: DesignVerificationProjection; reconciled?: boolean; onCriterion(id: string): void; onEvidence(ref: string): void; save?(sourceDigest: string | null, draft: StoryboardEdit[]): Promise<DesignStoryboardProjection> }) {
  const [source, setSource] = useState<DesignStoryboardProjection>(), [draft, setDraft] = useState<StoryboardEdit[]>(), [error, setError] = useState<string>(), [busy, setBusy] = useState(false);
  const [baseDigest, setBaseDigest] = useState<string | null>(null);
  const refresh = async () => {
    setBusy(true);
    try {
      const next = await api.request<DesignStoryboardProjection>('getDesignStoryboard', { params: { id: projectId } });
      if (next.projectId !== projectId) throw new Error('设计过程范围不一致');
      setSource(next); setError(undefined);
      if (!draft) { setDraft(next.chapters.map(({ chapterId, caption, status }) => ({ chapterId, caption, status }))); setBaseDigest(next.sourceDigest); }
    } catch (reason) { setError(reason instanceof Error ? reason.message : '读取失败，草稿保留'); }
    finally { setBusy(false); }
  };
  useEffect(() => { void refresh(); }, [api, projectId]);
  const persist = async () => {
    if (!save || !draft) return; setBusy(true);
    try { const next = await save(baseDigest, draft); setSource(next); setBaseDigest(next.sourceDigest); setDraft(next.chapters.map(({ chapterId, caption, status }) => ({ chapterId, caption, status }))); setError(undefined); }
    catch (reason) { setError(`${reason instanceof Error ? reason.message : '保存失败'}；本地草稿已保留，请对照最新内容后再保存。`); }
    finally { setBusy(false); }
  };
  return h('section', { className: 'design-storyboard-panel', 'aria-label': '设计过程' },
    h('h3', {}, '设计过程'), h('p', {}, `当前条件范围：${projection?.scope.directionId ?? '项目主依据'}；历史引用保留原版本。`), h('p', {}, '按设计问题组织理由与固定版本证据；章节确认不代表采纳或条件通过。'),
    error && h('p', { role: 'alert' }, error),
    source && source.sourceDigest !== baseDigest && h('p', { role: 'alert' }, '源文件已变化，草稿基于旧版本。请对照差异；保存会检查版本。'),
    h('button', { type: 'button', disabled: busy, onClick: () => void refresh() }, '读取最新叙事'),
    h('button', { type: 'button', disabled: busy || !save || !draft?.length, onClick: () => void persist() }, '保存叙事草稿'),
    !save && h('p', {}, '当前只读；本地标题与顺序编辑尚未写入项目。'),
    ...(source?.issues ?? []).map((issue, index) => h('p', { key: index }, issue.message)),
    ...(draft ?? []).map((chapter, index) => {
      const original = source?.chapters.find(value => value.chapterId === chapter.chapterId);
      return h('article', { key: chapter.chapterId, className: 'design-story-chapter' },
        h('label', {}, `章节 ${index + 1}`, h('textarea', { value: chapter.caption, onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => setDraft(previous => previous?.map(value => value.chapterId === chapter.chapterId ? { ...value, caption: event.target.value } : value)) })),
        h('button', { type: 'button', disabled: index === 0, onClick: () => setDraft(value => value && reorderStory(value, index, -1)) }, '上移'),
        h('button', { type: 'button', disabled: index === (draft?.length ?? 0) - 1, onClick: () => setDraft(value => value && reorderStory(value, index, 1)) }, '下移'),
        h('label', {}, h('input', { type: 'checkbox', checked: chapter.status === 'confirmed', onChange: (event: React.ChangeEvent<HTMLInputElement>) => setDraft(previous => previous?.map(value => value.chapterId === chapter.chapterId ? { ...value, status: event.target.checked ? 'confirmed' : 'draft' } : value)) }), '叙事已确认'),
        h('p', {}, original?.decisionRationale ?? '尚无已确认的决定理由'),
        ...(original?.references ?? []).map((reference, n) => {
          const current = reference.ref.kind === 'criterion' ? projection?.evaluations.find(value => value.criterionId === reference.ref.id) : undefined;
          return h('section', { key: n }, h('p', {}, `${reference.ref.kind}：${reference.ref.id}@${reference.ref.version}`),
            h('p', {}, reference.historical?.text ?? reference.historical?.title ?? reference.issue?.message ?? '固定版本来源不可用'),
            reference.ref.kind === 'criterion' && h('button', { type: 'button', onClick: () => onCriterion(reference.ref.id) }, `${reconciled ? '当前条件' : '协调中 / 保留状态'}：${current ? ({ satisfied: '满足', violated: '不满足', unknown: '未知', stale: '已过期' }[current.verdict]) : '未知'}${current && current.definitionDigest !== reference.ref.version ? ' · 定义已变化' : ''}`),
            ...(reference.historical?.evidenceRefs ?? []).map(ref => h('button', { type: 'button', key: ref, onClick: () => onEvidence(ref) }, `历史证据：${ref}`)));
        }),
        ...(original?.issues ?? []).map((issue, n) => h('p', { key: n }, issue.message)));
    }));
}
