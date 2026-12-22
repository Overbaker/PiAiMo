// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveLocale, savedLocale } from '../src/i18n.js';

const storage = (value: string | null) => ({ getItem: () => value });
const browser = (...languages: string[]) => ({ languages, language: languages[0] ?? '' });

test('a saved choice overrides the browser preference', () => {
  assert.equal(resolveLocale(storage('en'), browser('zh-CN')), 'en');
  assert.equal(resolveLocale(storage('zh'), browser('en-US')), 'zh');
});

test('without a saved choice Chinese browsers get Chinese and every other language gets English', () => {
  assert.equal(resolveLocale(storage(null), browser('zh-TW', 'en')), 'zh');
  assert.equal(resolveLocale(storage(null), browser('de-DE', 'fr')), 'en');
  assert.equal(resolveLocale(storage(null), browser()), 'en');
  assert.equal(resolveLocale(undefined, undefined), 'en');
});

test('unreadable or foreign stored values are ignored', () => {
  assert.equal(savedLocale({ getItem: () => { throw new Error('denied'); } }), undefined);
  assert.equal(savedLocale(storage('fr')), undefined);
  assert.equal(resolveLocale(storage('fr'), browser('zh-CN')), 'zh');
});
