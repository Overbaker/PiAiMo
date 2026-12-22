// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { assertContract, type TaskPlan } from '@aimo/contracts';
import { parseTodo, readTodoPlan, todoPath } from '../src/durable/todo-plan.js';

test('a Markdown checklist becomes a contract-valid task plan with pending, running and completed steps', () => {
  const plan = parseTodo('# Restore the tower\n\nnotes are ignored\n- [x] Massing\n- [~] Facade fins\n* [ ] Export 3dm\n- not a task\n', 'run-1', '2026-10-13T04:40:00.000Z')!;
  assertContract<TaskPlan>('TaskPlan', plan);
  assert.equal(plan.goal, 'Restore the tower');
  assert.deepEqual(plan.steps.map(step => [step.title, step.status]), [['Massing', 'completed'], ['Facade fins', 'running'], ['Export 3dm', 'pending']]);
  assert.equal(parseTodo('no checklist here', 'run-1', '2026-10-13T04:40:00.000Z'), undefined);
  assert.equal(parseTodo('- [ ] only step', 'run-1', '2026-10-13T04:40:00.000Z')!.goal, 'only step');
  assert.equal(parseTodo(Array.from({ length: 80 }, (_, index) => `- [ ] step ${index}`).join('\n'), 'run-1', '2026-10-13T04:40:00.000Z')!.steps.length, 64);
});

test('the checklist is read from the conversation scratch directory and is absent until written', () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-todo-'));
  try {
    assert.equal(readTodoPlan(directory, 'conversation', 'run'), undefined);
    const path = todoPath(directory, 'conversation');
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, '- [x] done\n- [ ] next\n');
    assert.deepEqual(readTodoPlan(directory, 'conversation', 'run')!.steps.map(step => step.status), ['completed', 'pending']);
    writeFileSync(path, 'x'.repeat(65 * 1024));
    assert.equal(readTodoPlan(directory, 'conversation', 'run'), undefined);
    // A model-made link must not expose another conversation's checklist (or any other cloud file).
    const other = todoPath(directory, 'other');
    mkdirSync(dirname(other), { recursive: true });
    writeFileSync(other, '- [ ] secret step\n');
    unlinkSync(path); symlinkSync(other, path);
    assert.equal(readTodoPlan(directory, 'conversation', 'run'), undefined);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
