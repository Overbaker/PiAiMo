// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';

function replaceGlobals(values: Record<string, unknown>): () => void {
  const originals = Object.fromEntries(Object.keys(values).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, { value, configurable: true });
  return () => { for (const [key, descriptor] of Object.entries(originals)) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); } };
}

test('switching from Chinese to English saves the choice and reloads once', async () => {
  const { locale, setLocale } = await import('../src/i18n.js');
  assert.equal(locale, 'zh');
  const values = new Map<string, string>();
  let reloads = 0;
  const restore = replaceGlobals({ localStorage: { setItem: (key: string, value: string) => values.set(key, value) }, location: { reload: () => { reloads++; } } });
  try {
    assert.equal(await setLocale('en'), true);
    assert.equal(values.get('aimo.locale'), 'en');
    assert.equal(reloads, 1);
  } finally { restore(); }
});

test('blocked persistent storage uses the session choice before reloading', async () => {
  const { setLocale } = await import('../src/i18n.js');
  const values = new Map<string, string>();
  let reloads = 0;
  const restore = replaceGlobals({ localStorage: { setItem: () => { throw new Error('denied'); } }, sessionStorage: { setItem: (key: string, value: string) => values.set(key, value) }, location: { reload: () => { reloads++; } } });
  try {
    assert.equal(await setLocale('en'), true);
    assert.equal(values.get('aimo.locale'), 'en');
    assert.equal(reloads, 1);
  } finally { restore(); }
});

test('when both storages throw switching returns false without reloading', async () => {
  const { setLocale } = await import('../src/i18n.js');
  let reloads = 0;
  const blocked = { setItem: () => { throw new Error('denied'); } };
  const restore = replaceGlobals({ localStorage: blocked, sessionStorage: blocked, location: { reload: () => { reloads++; } } });
  try {
    assert.equal(await setLocale('en'), false);
    assert.equal(reloads, 0);
  } finally { restore(); }
});

test('Chinese API errors map known codes and keep unknown server text verbatim', async () => {
  const { ApiFailure } = await import('../src/api.js');
  const { errorMessage } = await import('../src/design-canvas/error-copy.js');
  const detail = { code: 'device_offline', message: 'Server device message', category: 'transport' as const, retryPolicy: 'reconcile_first' as const, traceId: 'sample' };
  assert.equal(errorMessage(new ApiFailure(503, detail)), '设备离线，连接后继续');
  assert.equal(errorMessage(new ApiFailure(400, { ...detail, code: 'future_code' })), detail.message);
});

test('a choice that only session storage accepted wins on the next load', async () => {
  const { browserChoice, resolveLocale, setLocale } = await import('../src/i18n.js');
  const english = { languages: ['en-US'], language: 'en-US' };
  const session = new Map<string, string>();
  const restore = replaceGlobals({
    localStorage: { getItem: () => 'en', setItem: () => { throw new Error('quota'); } },
    sessionStorage: { getItem: (key: string) => session.get(key) ?? null, setItem: (key: string, value: string) => session.set(key, value) },
    location: { reload: () => {} } });
  try {
    assert.equal(await setLocale('en'), true);
    assert.equal(resolveLocale(browserChoice, english), 'en');
    session.set('aimo.locale', 'zh');
    assert.equal(resolveLocale(browserChoice, english), 'zh');
  } finally { restore(); }
  const unreadable = replaceGlobals({ localStorage: { getItem: () => { throw new Error('denied'); } }, sessionStorage: { getItem: () => 'zh' } });
  try { assert.equal(resolveLocale(browserChoice, english), 'zh'); } finally { unreadable(); }
});
