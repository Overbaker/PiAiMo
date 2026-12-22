// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain ESM script without declarations
import { hanViolations } from '../scripts/han-scan.mjs';

type Violation = { file: string; line: number; text: string };
test('interface copy lives in pick() tables, not hard-coded in modules', () => {
  const violations = (hanViolations() as Violation[]).map((v) => `${v.file}:${v.line}: ${v.text}`);
  assert.deepEqual(violations, [], 'move these strings into a *.text.ts table with zh and en entries');
});
