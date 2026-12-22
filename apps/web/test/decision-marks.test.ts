// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 9.2: decisions answered on cards — a mark drawn over the card image, or a text answer labelled with its card.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { AuthSession, Run, TaskAction, TaskActionDecision } from '@aimo/contracts/web';
import { assertContract } from '@aimo/contracts/web';
import { ApiClient } from '../src/api.js';
import { DesignCanvasController } from '../src/design-canvas/controller.js';
import { markAnswer, markQuestion } from '../src/design-canvas/task-actions.js';
import { strokeRegion } from '../src/design-canvas/sketch-pad.js';
import { latestRunImage } from '../src/design-canvas/task-card.js';

const action = (patch: Partial<TaskAction> = {}): TaskAction => ({
  actionId: 'input-1', runId: 'run', revision: 2, kind: 'input', status: 'open', title: '补充任务信息', reason: '入口移到哪里？',
  questions: [{ questionId: 'where', kind: 'text', prompt: '入口移到哪里？', required: true }], artifactRefs: [], targets: [], ...patch,
});

test('a mark answers the text question only when every other question is optional; working-set proposals are never marked', () => {
  assert.equal(markQuestion(action())?.questionId, 'where');
  assert.equal(markQuestion(action({ questions: [{ questionId: 'where', kind: 'text', prompt: 'p', required: true }, { questionId: 'note', kind: 'text', prompt: 'n', required: false }] }))?.questionId, 'where');
  assert.equal(markQuestion(action({ questions: [{ questionId: 'where', kind: 'text', prompt: 'p', required: true }, { questionId: 'pick', kind: 'choice', prompt: 'c', required: true, options: [{ optionId: 'a', label: 'A' }] }] })), undefined, 'another required question would stay unanswered');
  assert.equal(markQuestion(action({ questions: [{ questionId: 'pick', kind: 'choice', prompt: 'c', required: true, options: [{ optionId: 'a', label: 'A' }] }] })), undefined);
  assert.equal(markQuestion(action({ kind: 'working_set' })), undefined);
});

test('a mark answer is a canonical text answer carrying the sketch, the marked image, its region and the card label', () => {
  const mark = { artifactRef: { artifactId: 'sketch', version: 1 }, sourceArtifactRef: { artifactId: 'plan', version: 3 }, region: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 } };
  const answers = markAnswer({ questionId: 'where' }, mark, { title: '  总平面图  ' });
  assert.deepEqual(answers, [{ questionId: 'where', kind: 'text', text: '', contextLabel: '总平面图', mark }]);
  assertContract<TaskActionDecision>('TaskActionDecision', { expectedRevision: 2, clientRequestId: 'c', answers });
  assert.deepEqual(markAnswer({ questionId: 'where' }, { artifactRef: mark.artifactRef }), [{ questionId: 'where', kind: 'text', text: '', mark: { artifactRef: mark.artifactRef } }]);
  assert.throws(() => assertContract('TaskActionDecision', { expectedRevision: 2, clientRequestId: 'c', answers: [{ ...answers[0], mark: { ...mark, region: { x: 0, y: 0, width: 2, height: 1 } } }] }), 'a region outside 0..1 is refused by the contract');
});

test('the mark region is the stroke bounds within the drawn image, clipped and normalized', () => {
  const image = { x: 300, y: 0, width: 600, height: 800 };
  assert.deepEqual(strokeRegion([[{ x: 360, y: 80 }, { x: 480, y: 400 }]], image), { x: 0.1, y: 0.1, width: 0.2, height: 0.4 });
  assert.deepEqual(strokeRegion([[{ x: 100, y: 400 }, { x: 600, y: 900 }]], image), { x: 0, y: 0.5, width: 0.5, height: 0.5 }, 'strokes beyond the image are clipped');
  assert.equal(strokeRegion([[{ x: 10, y: 10 }, { x: 200, y: 700 }]], image), undefined, 'marks entirely beside the image have no region');
  assert.equal(strokeRegion([], image), undefined);
  assert.deepEqual(strokeRegion([[{ x: 0, y: 0 }, { x: 600, y: 400 }]]), { x: 0, y: 0, width: 0.5, height: 0.5 }, 'a blank sheet uses the whole canvas');
});

test('a task card marks over the newest available image the run produced', () => {
  const run = { artifactRefs: [{ artifactId: 'a', version: 1 }, { artifactId: 'b', version: 1 }, { artifactId: 'log', version: 1 }], deliverableRefs: [] } as unknown as Run;
  const artifacts = [
    { artifactId: 'a', version: 1, mediaType: 'image/png', availability: 'available' },
    { artifactId: 'b', version: 1, mediaType: 'image/png', availability: 'missing' },
    { artifactId: 'log', version: 1, mediaType: 'text/plain', availability: 'available' },
  ] as never;
  assert.deepEqual(latestRunImage(run, artifacts), { artifactId: 'a', version: 1 });
  assert.equal(latestRunImage({ ...run, artifactRefs: [] } as Run, artifacts), undefined);
});

test('a dock answer carries the card it was asked from as its context label, also across a decision revision', async () => {
  const api = new ApiClient(); api.session = { principal: { principalId: 'owner' }, csrfToken: 't', expiresAt: '2099-01-01T00:00:00Z' } as AuthSession;
  const sent: TaskActionDecision[] = [];
  api.request = async <T>(operation: string, options?: { body?: unknown }) => {
    if (operation === 'decideTaskAction') { sent.push(structuredClone(options!.body as TaskActionDecision)); return { runId: 'run' } as T; }
    if (operation === 'listRuns' || operation === 'getRun') return [] as T;
    return {} as T;
  };
  const controller = new DesignCanvasController(api, 'project', 'board');
  (controller as unknown as { refreshRuns(): Promise<void> }).refreshRuns = async () => undefined;
  controller.answerInDock('run', action(), '总平面图');
  assert.equal(controller.state.answering?.contextLabel, '总平面图');
  controller.answerInDock('run', action({ revision: 3 }));
  assert.equal(controller.state.answering?.contextLabel, '总平面图', 'a re-announced decision keeps its card label');
  await controller.submitAnswer('向东移 3 米');
  assert.deepEqual(sent[0]!.answers, [{ questionId: 'where', kind: 'text', text: '向东移 3 米', contextLabel: '总平面图' }]);
  assert.equal(sent[0]!.expectedRevision, 3);
  controller.answerInDock('run', action({ actionId: 'input-2' }));
  assert.equal(controller.state.answering?.contextLabel, undefined, 'another decision starts without a label');
});
