// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';

Object.defineProperty(globalThis, 'navigator', { value: { languages: ['en-US'], language: 'en-US' }, configurable: true });

const modules = [
  ['api', 'apiText'],
  ['artifact-presentation', 'artifactPresentationText'],
  ['events', 'eventsText'],
  ['glb-viewer', 'glbViewerText'],
  ['meshopt-client', 'meshoptClientText'],
  ['meshopt-worker', 'meshoptWorkerText'],
  ['pdf-preview', 'pdfPreviewText'],
  ['source-editor-loader', 'sourceEditorLoaderText'],
  ['source-editor-toggle', 'sourceEditorToggleText'],
  ['source-editor', 'sourceEditorText'],
  ['stitch-transition', 'stitchTransitionText'],
  ['workbench-location', 'workbenchLocationText'],
  ['ui/dialog', 'dialogText'],
  ['ui/prompt-dialog', 'promptDialogText'],
  ['local-drafts/store', 'storeText'],
  ['local-drafts/hash', 'hashText'],
  ['local-drafts/worker', 'workerText'],
  ['local-drafts/marks', 'marksText'],
  ['local-drafts/transfer', 'transferText'],
  ['local-drafts/device-transfer', 'deviceTransferText'],
  ['local-drafts/controls', 'controlsText'],
  ['app', 'appText'],
  ['auth-flow', 'authFlowText'],
  ['target-presentation', 'targetPresentationText'],
  ['experience-libraries', 'experienceLibrariesText'],
  ['stitch-landing', 'stitchLandingText'],
] as const;

function samples(key: string): unknown[][] {
  switch (key) {
    case 'httpFailure': return [['Request', ' failed', 413]];
    case 'label': return [[true, 'sample.cs'], [false, 'sample.cs']];
    case 'date': return [[new Date('2026-01-02'), true], [new Date('2025-01-02'), false]];
    case 'alias': return [['GH', 'document', 1]];
    case 'group': return [['instance', 'association']];
    case 'account': return [['Sample name', 'sample-account']];
    case 'pageLimit': case 'recall': case 'minutes': case 'hours': case 'days': return [[0], [1], [2]];
    default: return [['Sample']];
  }
}

function verify(en: Record<string, unknown>, zh: Record<string, unknown>, path: string): void {
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort(), `${path} keys`);
  for (const [key, value] of Object.entries(en)) {
    const label = `${path}.${key}`;
    assert.equal(typeof value, typeof zh[key], `${label} type`);
    if (typeof value === 'function') {
      for (const args of samples(key)) assert.doesNotMatch(value(...args), /\p{Script=Han}/u, label);
    } else if (typeof value === 'string') {
      assert.doesNotMatch(value, /\p{Script=Han}/u, label);
    } else {
      assert.ok(value && typeof value === 'object', label);
      verify(value as Record<string, unknown>, zh[key] as Record<string, unknown>, label);
    }
  }
}

for (const [path, name] of modules) {
  test(`${path} has complete English copy and matching Chinese keys`, async () => {
    const module = await import(`../src/${path}.text.js`);
    const tables = module[`${name}ByLocale`];
    assert.equal(module[name], tables.en);
    verify(module[name], tables.zh, path);
  });
}

test('known API error codes render English and unknown server messages stay verbatim', async () => {
  const { ApiFailure } = await import('../src/api.js');
  const { errorMessage } = await import('../src/design-canvas/error-copy.js');
  const detail = { code: 'device_offline', message: '设备已离线。', category: 'transport' as const, retryPolicy: 'reconcile_first' as const, traceId: 'sample' };
  const known = new ApiFailure(503, detail);
  assert.equal(known.message, detail.message);
  assert.doesNotMatch(errorMessage(known), /\p{Script=Han}/u);
  assert.equal(errorMessage(new ApiFailure(400, { ...detail, code: 'future_code', message: '服务端原文' })), '服务端原文');
});

test('English copy keeps count plurals and user-authored names', async () => {
  const { pdfPreviewText } = await import('../src/pdf-preview.text.js');
  const { experienceLibrariesText } = await import('../src/experience-libraries.text.js');
  assert.equal(pdfPreviewText.pageLimit(1), 'The PDF has only 1 page.');
  assert.equal(pdfPreviewText.pageLimit(2), 'The PDF has only 2 pages.');
  assert.equal(experienceLibrariesText.recall(1), 'Referenced 1 experience entry');
  assert.equal(experienceLibrariesText.recall(2), 'Referenced 2 experience entries');
  const { projectTitle } = await import('../src/stitch-landing.js');
  assert.equal(projectTitle('用户项目'), '用户项目');
  const { TargetPresentation } = await import('../src/target-presentation.js');
  const target = { kind: 'host_selector' as const, deviceId: 'device', hostInstanceId: 'host', targetKind: 'Rhino' as const, scope: 'RhinoDocument' as const, documentId: 'document' };
  assert.equal(new TargetPresentation().label(target, '用户文档'), '用户文档');
});

test('the file-hash worker hashes originals and uses the requested language for fallback errors', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'self');
  let reply: (value: { hash?: string; error?: string }) => void;
  const worker = { onmessage: undefined as ((event: { data: unknown }) => void) | undefined, postMessage: (value: { hash?: string; error?: string }) => reply(value) };
  Object.defineProperty(globalThis, 'self', { value: worker, configurable: true });
  try {
    await import('../src/local-drafts/worker.js');
    const { hashDraftBlob } = await import('../src/local-drafts/hash.js');
    const send = (blob: Blob, locale: 'zh' | 'en') => new Promise<{ hash?: string; error?: string }>(resolve => {
      reply = resolve;
      worker.onmessage!({ data: { blob, locale } });
    });
    const blob = new Blob(['sample original']);
    assert.deepEqual(await send(blob, 'en'), { hash: await hashDraftBlob(blob) });
    const unreadable = { size: 1, slice: () => ({ arrayBuffer: async () => { throw 'unreadable'; } }) } as unknown as Blob;
    assert.deepEqual(await send(unreadable, 'en'), { error: 'File verification failed.' });
    assert.deepEqual(await send(unreadable, 'zh'), { error: '文件校验失败。' });
  } finally {
    if (original) Object.defineProperty(globalThis, 'self', original); else Reflect.deleteProperty(globalThis, 'self');
  }
});
