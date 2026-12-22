// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { aimoDocuments, PromptContextDoc, renderCoreSections, sectionBudgets, type CorePromptDocuments } from '../src/index.js';
import { identity } from './helpers.js';

test('pointing instructions fit their own 512 byte section without truncation', () => {
  const documents: CorePromptDocuments = { identity, context: { ...PromptContextDoc.definition.initial(), pageRoot: '/aimo/host/snapshot-0123456789abcdef' }, snapshot: aimoDocuments['aimo.snapshot'].definition.initial(), createdTargets: { targets: [] }, scope: { revision: 0, entries: [] }, unresolved: { executions: [] } };
  const sections = renderCoreSections(documents), pointing = sections.find(section => section.key === 'aimo.pointing')!;
  assert.equal(sectionBudgets['aimo.pointing'], 512);
  assert.ok(Buffer.byteLength(`<aimo.pointing>\n${pointing.body}\n</aimo.pointing>`) <= 512);
  assert.match(pointing.body, /included: 3; omitted: 0/);
  assert.match(pointing.body, /objectRefs override camera/);
  assert.match(pointing.body, /tagged objects by their tags/);
  assert.match(pointing.body, /read get_selected_objects_info once/);
  assert.equal(new Set(sections.map(section => section.key)).size, Object.keys(sectionBudgets).length);
  assert.equal(sections.find(section => section.key === 'aimo.scope')!.body, 'completeness: complete; included: 0; omitted: 0; page: /aimo/conversation/aimo.scope.jsonl');
});
