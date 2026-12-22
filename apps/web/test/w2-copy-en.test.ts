// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';

Object.defineProperty(globalThis, 'navigator', { value: { languages: ['en-US'], language: 'en-US' }, configurable: true });

const modules = [
  'card-model-preview', 'compare-results', 'hybrid-result-card', 'model-generation',
  'model-representations', 'model-view', 'native-create-journal', 'native-exact-open-model',
  'native-exact-open', 'native-module-return', 'native-return-flow', 'path-resource',
  'scene-renderer', 'visual-obligation', 'visual-preview',
];

test('model, native-open, and representation copy has complete English tables', async () => {
  for (const name of modules) {
    const table = await import(`../src/design-canvas/${name}.text.js`);
    assert.deepEqual(Object.keys(table.en).sort(), Object.keys(table.zh).sort(), name);
    const selected = table[name.replace(/-([a-z])/g, (_: string, letter: string) => letter.toUpperCase()) + 'Text'];
    assert.equal(selected, table.en, `${name} selects English`);
    for (const [key, value] of Object.entries(selected)) {
      const samples = typeof value === 'function'
        ? [0, 1, 2].map(count => value(...Array.from({ length: value.length }, () => count)))
        : [value];
      for (const sample of samples) {
        assert.equal(typeof sample, 'string', `${name}.${key}`);
        assert.doesNotMatch(sample as string, /\p{Script=Han}/u, `${name}.${key}`);
      }
    }
  }
});

test('English native and path errors map known codes and retain unknown server text', async () => {
  const { ApiFailure } = await import('../src/api.js');
  const { nativeRefusalMessage } = await import('../src/design-canvas/native-exact-open-model.js');
  const { generationErrorText } = await import('../src/design-canvas/model-generation.js');
  assert.doesNotMatch(generationErrorText('tripo_auth_failed', '服务端原文'), /\p{Script=Han}/u);
  assert.equal(generationErrorText('future_code', '服务端原文'), '服务端原文');
  const { addPathResource } = await import('../src/design-canvas/path-resource.js');
  const failure = (code: string, message: string) => new ApiFailure(409, { code, category: 'conflict', message, retryPolicy: 'never', traceId: 'test' });
  assert.doesNotMatch(nativeRefusalMessage(failure('document_target_stale', '服务端原文')), /\p{Script=Han}/u);
  assert.ok(nativeRefusalMessage(failure('future_code', '服务端原文')).endsWith('服务端原文'));
  const observed = {
    target: { kind: 'host_selector' as const, deviceId: 'device-a', hostInstanceId: 'host-a', targetKind: 'Rhino' as const, scope: 'RhinoDocument' as const, documentId: 'document-a', targetGeneration: 1 },
    displayName: 'User document', filePath: 'D:\\models\\user.3dm', availability: 'Ready' as const,
    observation: { state: 'available' as const, observedAt: null },
  };
  for (const code of ['resource_identity_invalid', 'future_code']) {
    const controller = {
      snapshot: () => ({ projectId: 'project-a' }),
      api: { request: async () => { throw failure(code, '服务端原文'); } },
    } as unknown as import('../src/design-canvas/controller.js').DesignCanvasController;
    await assert.rejects(addPathResource(controller, observed), error => {
      assert.ok(error instanceof Error);
      if (code === 'future_code') assert.equal(error.message, '服务端原文');
      else assert.doesNotMatch(error.message, /\p{Script=Han}/u);
      return true;
    });
  }
});
