// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { ExperienceEntrySummary, ExperienceLibrary, Run } from '@aimo/contracts/web';
import { evidenceLabel, filterEntries, kindLabel, orderLibraries, recallSummary, stateLabel } from '../src/experience-libraries.js';

/** aimo-automatic-experience-libraries (2026-09-28): home page Libraries section and task card recall line helpers. */
const library = (libraryId: string, kind: ExperienceLibrary['kind'], name: string, updatedAt?: string): ExperienceLibrary => ({ libraryId, kind, ...(kind === 'project' ? { projectId: libraryId } : {}), name, enabled: true, entryCount: 1, ...(updatedAt ? { updatedAt } : {}) });
const entry = (entryId: string, title: string, summary: string): ExperienceEntrySummary => ({ entryId, libraryId: 'p1', revision: 1, kind: 'worked', title, summary, evidenceLevel: 'observed', state: 'published', createdAt: '2026-09-28T09:00:00.000Z', updatedAt: '2026-09-28T09:00:00.000Z', recalledCount: 0 });

test('the shared library comes first, then project libraries by most recent update and name', () => {
  const ordered = orderLibraries([library('b', 'project', 'B', '2026-09-20T00:00:00Z'), library('shared', 'shared', '共享经验库'), library('a', 'project', 'A', '2026-09-27T00:00:00Z'), library('c', 'project', 'C')]);
  assert.deepEqual(ordered.map(value => value.libraryId), ['shared', 'a', 'b', 'c']);
});

test('entries narrow by title or summary text, case-insensitively, and an empty query keeps everything', () => {
  const entries = [entry('1', '百叶间距', '450–600 mm'), entry('2', 'Roof grid', 'Support grid at 6 m'), entry('3', 'Massing', 'podium setback')];
  assert.deepEqual(filterEntries(entries, '').map(e => e.entryId), ['1', '2', '3']);
  assert.deepEqual(filterEntries(entries, ' GRID ').map(e => e.entryId), ['2']);
  assert.deepEqual(filterEntries(entries, '600').map(e => e.entryId), ['1']);
  assert.deepEqual(filterEntries(entries, 'nothing'), []);
});

test('labels name evidence levels, states and kinds in both languages; observed entries read as unverified', () => {
  assert.equal(evidenceLabel('observed', 'zh'), '未验证'); assert.equal(evidenceLabel('verified', 'en'), 'verified');
  assert.equal(stateLabel('superseded', 'zh'), '已被取代'); assert.equal(stateLabel('archived', 'en'), 'archived');
  assert.equal(kindLabel('manual', 'zh'), '手工写入'); assert.equal(kindLabel('host_fact', 'en'), 'host fact');
});

test('a task card names how many entries its run recalled, lists them on hover, and says nothing without a recall', () => {
  const run = { experienceRecall: { at: '2026-09-28T09:10:00.000Z', budgetBytes: 6000, bytes: 300, queryDigest: 'sha256:0', entries: [{ entryId: 'entry-aaaa-1', revision: 2, libraryId: 'p1', evidenceLevel: 'observed', bytes: 200 }, { entryId: 'entry-bbbb-2', revision: 1, libraryId: 'shared', evidenceLevel: 'verified', bytes: 100 }] } } as unknown as Pick<Run, 'experienceRecall'>;
  const summary = recallSummary(run, new Map([['entry-aaaa-1', '百叶间距']]), 'zh')!;
  assert.equal(summary.label, '参考了 2 条经验');
  assert.equal(summary.title, '百叶间距\n共享 · entry-bb r1 · 已验证');
  assert.equal(recallSummary(run, undefined, 'en')!.label, 'Referenced 2 experience entries');
  assert.equal(recallSummary({}), undefined); assert.equal(recallSummary({ experienceRecall: { ...run.experienceRecall!, entries: [] } }), undefined);
});

test('the home page renders the Libraries section beside the projects for signed-in users, and the task card menu offers the only manual write', () => {
  const landing = readFileSync(new URL('../src/ui/landing/landing-page.tsx', import.meta.url), 'utf8');
  assert.match(landing, /accountName !== null && api && <LibrariesSection api=\{api\} \/>/);
  const root = readFileSync(new URL('../src/design-canvas/root.ts', import.meta.url), 'utf8');
  assert.match(root, /id: 'write-experience', label: rootText\.saveToLibrary2/);
  const copy = readFileSync(new URL('../src/design-canvas/root.text.ts', import.meta.url), 'utf8');
  assert.match(copy, /saveToLibrary2: '写入经验…'/);
  assert.match(root, /request<ExperienceEntryDetail>\('writeExperienceEntry'/);
  assert.equal((root.match(/writeExperienceEntry/g) ?? []).length, 1, 'one manual path');
  const card = readFileSync(new URL('../src/design-canvas/task-card.ts', import.meta.url), 'utf8');
  assert.match(card, /data-testid': 'task-card-recall'/);
});
