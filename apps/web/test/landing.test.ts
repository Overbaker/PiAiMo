// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Project } from '@aimo/contracts/web';
import { detectLocale } from '../src/i18n.js';
import { projectPreviewRef, relativeTime, visibleProjects } from '../src/stitch-landing.js';

const project = (projectId: string, name: string, updatedAt: string): Project => ({ projectId, name, defaultBoardId: `${projectId}-board`, createdAt: updatedAt, updatedAt });

test('the library lists the most recently updated projects first and filters favorites and search', () => {
  const projects = [project('a', '立面研究', '2026-09-20T00:00:00Z'), project('b', '屋顶结构', '2026-09-23T00:00:00Z'), project('c', '立面百叶', '2026-09-21T00:00:00Z')];
  assert.deepEqual(visibleProjects(projects, 'recent', '', new Set()).map(entry => entry.projectId), ['b', 'c', 'a']);
  assert.deepEqual(visibleProjects(projects, 'all', ' 立面 ', new Set()).map(entry => entry.projectId), ['a', 'c']);
  assert.deepEqual(visibleProjects(projects, 'fav', '', new Set(['c'])).map(entry => entry.projectId), ['c']);
  assert.equal(visibleProjects(Array.from({ length: 20 }, (_, index) => project(`p${index}`, `P${index}`, '2026-09-01T00:00:00Z')), 'recent', '', new Set()).length, 15);
});

test('library rows show a short relative time', () => {
  const now = Date.parse('2026-09-24T12:00:00Z');
  assert.equal(relativeTime('2026-09-24T11:59:30Z', now, 'zh'), '刚刚');
  assert.equal(relativeTime('2026-09-24T11:15:00Z', now, 'zh'), '45 分钟前');
  assert.equal(relativeTime('2026-09-24T09:00:00Z', now, 'zh'), '3 小时前');
  assert.equal(relativeTime('2026-09-21T12:00:00Z', now, 'zh'), '3 天前');
  assert.equal(relativeTime('2026-09-24T11:15:00Z', now, 'en'), '45 min ago');
  assert.equal(relativeTime('2026-09-01T12:00:00Z', now, 'en'), 'Sep 1');
  assert.equal(relativeTime('not a time', now), '');
});

test('a project preview is read only when the server supplies a well-formed artifact reference', () => {
  const plain = project('a', 'A', '2026-09-20T00:00:00Z');
  assert.equal(projectPreviewRef(plain), undefined);
  assert.deepEqual(projectPreviewRef({ ...plain, previewArtifactRef: { artifactId: 'art', version: 2 } } as Project), { artifactId: 'art', version: 2 });
  assert.equal(projectPreviewRef({ ...plain, previewArtifactRef: { artifactId: 'art' } } as unknown as Project), undefined);
});

test('the interface follows the first Chinese or English browser language and falls back to English', () => {
  assert.equal(detectLocale(['zh-TW', 'en-US']), 'zh');
  assert.equal(detectLocale(['fr-FR', 'en-GB', 'zh-CN']), 'en');
  assert.equal(detectLocale(['de-DE']), 'en');
  assert.equal(detectLocale([]), 'en');
});
