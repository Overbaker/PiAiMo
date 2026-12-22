// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';

Object.defineProperty(globalThis, 'navigator', { value: { languages: ['en-US'], language: 'en-US' }, configurable: true });

test('canvas shell, annotations and tools have complete English copy tables', async () => {
  const modules = await Promise.all([
    import('../src/design-canvas/root.text.js'),
    import('../src/design-canvas/controller.text.js'),
    import('../src/design-canvas/annotation-edits.text.js'),
    import('../src/design-canvas/annotation-layer.text.js'),
    import('../src/design-canvas/annotation-overlay.text.js'),
    import('../src/design-canvas/canvas-tools.text.js'),
  ]);
  for (const module of modules) {
    for (const [name, value] of Object.entries(module)) {
      if (!name.endsWith('TextByLocale')) continue;
      const { zh, en } = value as { zh: Record<string, unknown>; en: Record<string, unknown> };
      assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort(), name);
      assert.deepEqual(module[name.replace('ByLocale', '') as keyof typeof module], en, name);
      for (const [key, entry] of Object.entries(en)) {
        assert.equal(typeof entry, typeof zh[key], `${name}.${key}`);
        const values = typeof entry === 'function' ? [1, 2].map(n => entry(n, n, n, n)) : [entry];
        for (const text of values) {
          assert.equal(typeof text, 'string', `${name}.${key}`);
          assert.doesNotMatch(text as string, /\p{Script=Han}/u, `${name}.${key}`);
        }
      }
    }
  }
});

test('canvas counts use English singular and plural forms', async () => {
  const { rootText } = await import('../src/design-canvas/root.text.js');
  const { annotationOverlayText } = await import('../src/design-canvas/annotation-overlay.text.js');
  assert.equal(rootText.cardCount(1), '1 card');
  assert.equal(rootText.cardCount(2), '2 cards');
  assert.equal(rootText.areaCounts(1, 2), '1 object · 2 tasks');
  assert.equal(annotationOverlayText.annotationCount(1), '1 annotation');
  assert.equal(annotationOverlayText.annotationCount(2), '2 annotations');
});

test('controller errors use known API codes and preserve unmapped server text', async t => {
  const { ApiClient, ApiFailure } = await import('../src/api.js');
  const { DesignCanvasController } = await import('../src/design-canvas/controller.js');
  const api = new ApiClient();
  api.session = { principal: { principalId: 'test' } } as NonNullable<typeof api.session>;
  const controller = new DesignCanvasController(api, 'project', 'board');
  t.after(() => controller.dispose());
  controller.report(new ApiFailure(409, { code: 'device_offline', message: '服务端原文', category: 'conflict', retryPolicy: 'never', traceId: 'test' }));
  assert.doesNotMatch(controller.state.error!, /\p{Script=Han}/u);
  controller.report(new ApiFailure(409, { code: 'future_code', message: '未来服务端消息', category: 'conflict', retryPolicy: 'never', traceId: 'test' }));
  assert.equal(controller.state.error, '未来服务端消息');
});
