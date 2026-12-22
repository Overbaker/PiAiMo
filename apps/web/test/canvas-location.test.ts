// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { canvasResourceUrl, readCanvasResourceUrl } from '../src/design-canvas/location.js';
import { readWorkbenchLocation } from '../src/workbench-location.js';

test('canvas resource links retain exact versions and instance paths with legacy project routing', () => {
  const link = { projectId: 'p', boardId: 'b', resourceKind: 'workflow' as const, resourceId: 'facade', version: 3, instancePath: ['scheme-east', 'panel'] };
  const value = canvasResourceUrl('https://example.test/?theme=light#project=old&board=old&run=old', link);
  assert.deepEqual(readCanvasResourceUrl(value), link);
  assert.throws(() => canvasResourceUrl('https://example.test', { ...link, instancePath: ['scheme/east'] }));
  assert.deepEqual(readWorkbenchLocation(new URL(value).hash), { projectId: 'p', boardId: 'b' });
  assert.equal(new URL(value).searchParams.has('canvas'), false);
  assert.equal(new URL(value).searchParams.get('theme'), 'light');
});

test('canvas resource links reject ambiguous or inconsistent navigation and invalid versions', () => {
  const link = { projectId: 'p', boardId: 'b', resourceKind: 'artifact' as const, resourceId: 'image', version: 1 };
  const url = new URL(canvasResourceUrl('https://example.test', link));
  url.searchParams.append('canvasResource', JSON.stringify(link));
  assert.throws(() => readCanvasResourceUrl(url.href));
  url.searchParams.set('canvasResource', JSON.stringify(link)); url.hash = 'project=other&board=b';
  assert.throws(() => readCanvasResourceUrl(url.href));
  assert.throws(() => canvasResourceUrl('https://example.test', { ...link, version: 0 }));
  assert.equal(readCanvasResourceUrl('https://example.test/#project=p&board=b&card=old'), undefined);
  assert.equal(readCanvasResourceUrl('https://example.test/#project=p&board=b'), undefined);
});
