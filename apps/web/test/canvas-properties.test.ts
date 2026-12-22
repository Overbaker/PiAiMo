// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/**
 * Property tests for the canvas-centered workbench invariants (design.md UI2, UI3, UI4′, UI11, UI12,
 * UI15). Each property runs a seeded random generator so a failure reproduces from its seed; the
 * interaction-level halves of these properties are covered in tests/e2e/design-canvas-properties.spec.ts
 * (see openspec/changes/aimo-canvas-centered-workbench/PROPERTIES.md).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AuthSession, CanvasTaskArea, InputAnswer, Run, TaskAction, WorkerModelCatalog } from '@aimo/contracts/web';
import { ApiClient, ApiFailure } from '../src/api.js';
import { DesignCanvasController } from '../src/design-canvas/controller.js';
import { openDecisions, zoomLevel, type ZoomLevel } from '../src/design-canvas/run-status.js';
import { workerModelKey, workerRunConfig } from '../src/design-canvas/worker-model.js';
import { DialogueDock } from '../src/design-canvas/dialogue-dock.js';
import { dockIntent, referenceContext, type ConversationDocument } from '../src/design-canvas/conversation-inputs.js';
import { TooltipProvider } from '../src/ui/tooltip.js';

/** Park–Miller minimal standard generator: small, seedable and identical on every platform. */
function random(seed: number) {
  let state = seed % 2147483647 || 1;
  const next = () => (state = state * 16807 % 2147483647) / 2147483647;
  return { next, int: (n: number) => Math.floor(next() * n), pick: <T>(values: readonly T[]): T => values[Math.floor(next() * values.length)]!, chance: (p: number) => next() < p };
}

const session = (principalId: string) => ({ principal: { principalId }, csrfToken: 'token', expiresAt: '2099-01-01T00:00:00Z' }) as AuthSession;
const choice = (actionId: string, revision = 1, runId = 'run'): TaskAction => ({ actionId, runId, revision, kind: 'input', status: 'open', title: '决定', reason: '', questions: [{ questionId: 'choice', kind: 'choice', prompt: '选择', required: true, options: [{ optionId: 'a', label: 'A' }, { optionId: 'b', label: 'B' }] }], artifactRefs: [], targets: [] });
const textAction = (actionId: string, questions: string[], runId = 'run'): TaskAction => ({ ...choice(actionId, 1, runId), questions: questions.map(questionId => ({ questionId, kind: 'text' as const, prompt: `问题 ${questionId}`, required: true })) } as TaskAction);
const area = (patch: Partial<CanvasTaskArea> = {}): CanvasTaskArea => ({ areaId: 'a', projectId: 'p', boardId: 'b', revision: 0, boardRevision: 0, title: 'A', workflowRefs: [], discussionRefs: [], runRefs: [], adoptedRefs: [], placements: [], viewport: { x: 0, y: 0, zoom: 1 }, draft: { intent: '', references: [] }, collapsed: false, createdAt: '2026-09-24T00:00:00Z', updatedAt: '2026-09-24T00:00:00Z', ...patch });
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

// UI2 — step events reach the status bar within one second and are applied at most twice per second.
test('UI2: run refreshes follow every event within one second, never overlap and start at most twice per second (property)', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  // Seeds with fast reads check the one-second budget; the slow-read seeds (reads up to 1.5 s, as on a
  // congested link) check that refreshes still never overlap and every event is eventually read.
  for (const [seed, slow] of [[11, false], [23, false], [37, false], [41, false], [59, false], [67, true], [83, true]] as const) {
    const rng = random(seed), api = new ApiClient(); api.session = session('a');
    const controller = new DesignCanvasController(api, 'project', 'board');
    // Each refresh records how many events had been issued when it started: it reads state at least that new.
    const refreshes: Array<{ start: number; covered: number; end?: number }> = [];
    const events: number[] = [];
    let running = 0, overlap = false;
    // A refresh takes up to 400 ms (the service read); the budget leaves 100 ms for rendering.
    controller.refreshRuns = async () => {
      if (running) overlap = true;
      running++; const entry: { start: number; covered: number; end?: number } = { start: Date.now(), covered: events.length }; refreshes.push(entry);
      await new Promise(resolve => setTimeout(resolve, 20 + rng.int(slow ? 1480 : 380)));
      running--; entry.end = Date.now();
    };
    let clock = 0;
    for (let step = 0; step < 600; step++) {
      // Bursty stream: quiet gaps, then several events a few milliseconds apart.
      if (rng.chance(.08)) { const burst = 1 + rng.int(6); for (let index = 0; index < burst; index++) { events.push(Date.now()); controller.requestRunRefresh(); } }
      t.mock.timers.tick(10); clock += 10; await flush();
    }
    for (let index = 0; index < 400; index++) { t.mock.timers.tick(10); await flush(); }
    assert.equal(overlap, false, `seed ${seed}: refreshes overlapped`);
    for (let index = 1; index < refreshes.length; index++) assert.ok(refreshes[index]!.start - refreshes[index - 1]!.start >= 500, `seed ${seed}: two refreshes started ${refreshes[index]!.start - refreshes[index - 1]!.start} ms apart`);
    for (const [index, event] of events.entries()) {
      const covering = refreshes.find(refresh => refresh.covered > index);
      assert.ok(covering?.end !== undefined, `seed ${seed}: event at ${event} never refreshed`);
      if (!slow) assert.ok(covering.end - event <= 1000, `seed ${seed}: event at ${event} applied after ${covering.end - event} ms`);
    }
    controller.dispose();
    assert.ok(clock > 0 && events.length > 10, 'the generator produced events');
  }
});

// UI3 — any zoom maps to exactly one of three levels, levels never decrease as zoom grows, and a
// sequence only changes level in the direction the zoom moved.
test('UI3: detail levels are total, monotone in zoom for any previous level, and follow the direction of each zoom change (property)', () => {
  const order: ZoomLevel[] = ['overview', 'preview', 'detail'];
  const rng = random(1234);
  for (let index = 0; index < 5000; index++) {
    const previous = rng.chance(.25) ? undefined : rng.pick(order);
    const a = rng.next() * 4, b = rng.next() * 4, [low, high] = a <= b ? [a, b] : [b, a];
    const levelLow = zoomLevel(low, previous), levelHigh = zoomLevel(high, previous);
    assert.ok(order.includes(levelLow) && order.includes(levelHigh));
    assert.ok(order.indexOf(levelLow) <= order.indexOf(levelHigh), `zoom ${low} → ${levelLow} but ${high} → ${levelHigh} from ${previous}`);
  }
  let level: ZoomLevel | undefined, zoom = 1;
  for (let index = 0; index < 5000; index++) {
    const next = Math.min(4, Math.max(.02, zoom * (rng.chance(.5) ? 1 + rng.next() * .3 : 1 / (1 + rng.next() * .3))));
    const before = level; level = zoomLevel(next, level);
    if (before) {
      const moved = order.indexOf(level) - order.indexOf(before);
      if (next > zoom) assert.ok(moved >= 0, `zooming in from ${zoom} to ${next} lowered ${before} to ${level}`);
      if (next < zoom) assert.ok(moved <= 0, `zooming out from ${zoom} to ${next} raised ${before} to ${level}`);
    }
    zoom = next;
  }
});

// UI4′ — the pending count equals the number of distinct open decision identities and each decision
// belongs to exactly one canonical card, whatever the replays, duplicate placements and card mix.
test('UI4′: open decisions are counted once per identity and land on one canonical card despite replays and duplicate placements (property)', () => {
  const rng = random(4242);
  for (let round = 0; round < 400; round++) {
    const runIds = Array.from({ length: 1 + rng.int(4) }, (_, index) => `run-${index}`);
    const artifacts = Array.from({ length: 1 + rng.int(4) }, (_, index) => ({ artifactId: `art-${index}`, version: 1 + rng.int(2) }));
    const placements: CanvasTaskArea['placements'] = [];
    for (const runId of runIds) for (let copy = rng.int(3); copy > 0; copy--) placements.push({ placementId: `task-${runId}-${copy}`, resourceRef: { kind: 'task', resourceId: runId }, position: { x: 0, y: 0 }, width: 320, height: 210, collapsed: false, locked: false });
    for (const artifact of artifacts) for (let copy = rng.int(3); copy > 0; copy--) placements.push({ placementId: `card-${artifact.artifactId}-${copy}`, resourceRef: { kind: 'artifact', resourceId: artifact.artifactId, version: rng.chance(.8) ? artifact.version : artifact.version + 1 }, position: { x: 0, y: 0 }, width: 320, height: 210, collapsed: false, locked: false });
    for (let index = placements.length - 1; index > 0; index--) { const other = rng.int(index + 1); [placements[index], placements[other]] = [placements[other]!, placements[index]!]; }
    const shared = Array.from({ length: rng.int(3) }, (_, index) => `shared-${index}`);
    const runs = runIds.map(runId => {
      const actions: TaskAction[] = [];
      for (let index = rng.int(4); index > 0; index--) {
        const actionId = rng.chance(.3) && shared.length ? rng.pick(shared) : `${runId}-d${index}`;
        const refs = rng.chance(.5) ? [rng.pick(artifacts)] : [];
        const action = { ...choice(actionId, 1 + rng.int(3), runId), status: rng.chance(.8) ? 'open' as const : 'resolved' as const, artifactRefs: refs };
        actions.push(action);
        // A replayed event delivers the same decision again, possibly at a newer revision.
        if (rng.chance(.3)) actions.push({ ...action, revision: action.revision + rng.int(2) });
      }
      return { runId, conversationId: 'c', phase: 'waiting_input', outcome: null, acceptedAt: '2026-09-24T00:00:00Z', revision: 1, eventCursor: 0, frozenInput: { intent: runId }, frozenInputRefs: [], executionSummaries: [], artifactRefs: [], cancelSummary: { requested: false }, taskActions: actions } as unknown as Run;
    });
    const inArea = runIds.filter(() => rng.chance(.85));
    const target = area({ runRefs: inArea, placements });
    const decisions = openDecisions(target, runs);
    const expected = new Set(runs.filter(run => inArea.includes(run.runId)).flatMap(run => (run.taskActions ?? []).filter(action => action.status === 'open').map(action => `${run.runId}:${action.actionId}`)));
    const identities = decisions.map(value => `${value.run.runId}:${value.action.actionId}`);
    assert.equal(new Set(identities).size, identities.length, `round ${round}: a decision was listed twice`);
    assert.deepEqual(new Set(identities), expected, `round ${round}: the pending count differs from the distinct open decisions`);
    for (const decision of decisions) {
      const canonical = placements.find(placement => placement.resourceRef.kind === 'artifact' && decision.action.artifactRefs.some(ref => ref.artifactId === placement.resourceRef.resourceId && ref.version === placement.resourceRef.version))
        ?? placements.find(placement => placement.resourceRef.kind === 'task' && placement.resourceRef.resourceId === decision.run.runId);
      assert.equal(decision.placementId, canonical?.placementId, `round ${round}: decision ${decision.action.actionId} is not on its canonical card`);
    }
    // Card badges partition the placed decisions: summed badges never exceed the status-bar count.
    const badges = new Map<string, number>();
    for (const decision of decisions) if (decision.placementId) badges.set(decision.placementId, (badges.get(decision.placementId) ?? 0) + 1);
    assert.equal([...badges.values()].reduce((sum, value) => sum + value, 0), decisions.filter(value => value.placementId).length);
  }
});

// UI11 — the dock's context tag stays bound to the question it was opened for, across switches,
// resolutions and in-flight submissions; an answer is always sent to the question shown when sent.
test('UI11: the answering tag stays bound to the question it was opened for across switches and in-flight answers (property)', async () => {
  for (const seed of [5, 17, 29, 71]) {
    const rng = random(seed), api = new ApiClient(); api.session = session('a');
    const sent: Array<{ runId: string; actionId: string; questionId: string }> = [];
    const releases: Array<() => void> = [];
    api.request = async <T>(operation: string, options?: any) => {
      if (operation !== 'decideTaskAction') throw new Error('unexpected ' + operation);
      sent.push({ runId: options.params.id, actionId: options.params.actionId, questionId: options.body.answers[0].questionId });
      await new Promise<void>(resolve => releases.push(resolve));
      return { runId: options.params.id } as T;
    };
    const controller = new DesignCanvasController(api, 'project', 'board');
    controller.refreshRuns = async () => {};
    const actions = [textAction('d1', ['q1', 'q2'], 'r1'), textAction('d2', ['q3'], 'r1'), textAction('d3', ['q4'], 'r2')];
    let expected: { runId: string; actionId: string; questionId: string } | undefined;
    const pending: Array<Promise<void>> = [];
    let released = 0;
    for (let step = 0; step < 120; step++) {
      const move = rng.int(4);
      if (move === 0) {
        const action = rng.pick(actions);
        controller.answerInDock(action.runId, action);
        // Reopening the same decision keeps its current question; another decision starts at its first.
        const keep = expected && expected.runId === action.runId && expected.actionId === action.actionId ? expected.questionId : undefined;
        expected = { runId: action.runId, actionId: action.actionId, questionId: keep ?? action.questions[0]!.questionId };
      } else if (move === 1) { controller.clearAnswering(); expected = undefined; }
      else if (move === 2 && controller.state.answering) {
        const before = sent.length, bound = controller.state.answering;
        pending.push(controller.submitAnswer('答复').catch(() => undefined));
        await flush();
        if (sent.length > before) assert.deepEqual(sent.at(-1), { runId: bound.runId, actionId: bound.action.actionId, questionId: bound.questionId }, `seed ${seed}: answer sent to another question`);
      } else if (releases.length) {
        // Resolve the oldest in-flight answer: the tag may clear only if it shows that answer's question.
        const shownBefore = controller.state.answering, resolved = sent[released++]!;
        releases.shift()!(); await flush();
        if (controller.state.answering === undefined && shownBefore) {
          assert.deepEqual({ runId: shownBefore.runId, actionId: shownBefore.action.actionId, questionId: shownBefore.questionId }, resolved, `seed ${seed}: resolving another question's answer cleared the tag`);
          expected = undefined;
        }
      }
      const answering = controller.state.answering;
      if (expected) {
        assert.ok(answering, `seed ${seed} step ${step}: the tag disappeared while a question was open`);
        assert.deepEqual({ runId: answering.runId, actionId: answering.action.actionId, questionId: answering.questionId }, expected, `seed ${seed} step ${step}: the tag moved to another question`);
        assert.equal(answering.prompt, answering.action.questions.find(question => question.questionId === answering.questionId)?.prompt);
      } else assert.equal(answering, undefined, `seed ${seed} step ${step}: a tag appeared that nobody opened`);
    }
    for (const release of releases) release();
    await Promise.all(pending);
  }
});

// UI12 — a model choice only narrows the allowed set to one offered model; no choice, a withdrawn
// model or a disabled catalog leaves routing to the service.
test('UI12: worker model choice only narrows to a model the catalog offers (property)', () => {
  const rng = random(99);
  const ids = ['gpt-6-sol', 'claude-opus-5-5', 'gemini-4', 'local-small', 'retired'];
  for (let index = 0; index < 2000; index++) {
    const models = ids.filter(() => rng.chance(.6)).map(id => ({ provider: rng.pick(['openai-codex', 'anthropic', 'google']), id }));
    const catalog: WorkerModelCatalog | undefined = rng.chance(.1) ? undefined : { enabled: rng.chance(.85), models, ...(rng.chance(.7) && models.length ? { defaultModel: rng.pick(models).id } : {}) } as WorkerModelCatalog;
    const key = rng.chance(.2) ? undefined : `${rng.pick(['openai-codex', 'anthropic', 'google'])}/${rng.pick(ids)}`;
    const config = workerRunConfig(catalog, key);
    const offered = catalog?.enabled ? catalog.models.find(model => workerModelKey(model) === key) : undefined;
    if (!offered) assert.equal(config, undefined, `${key} is not offered, yet routing was narrowed`);
    else assert.deepEqual(config, { allowedModels: [offered] });
    if (config) assert.ok(config.allowedModels.every(model => catalog!.models.includes(model)), 'narrowing never adds a model');
  }
});

function renderDock(patch: Partial<DesignCanvasController['state']>, activeRun?: Run): string {
  const api = new ApiClient(); api.session = session('a');
  const controller = new DesignCanvasController(api, 'project', 'board');
  controller.state = { ...controller.state, projectExtensionProfile: { revision: 0, extensions: ['aimo-core', 'workers'] }, ...patch };
  return renderToStaticMarkup(h(TooltipProvider, { children: h(DialogueDock, { controller, area: area(), ...(activeRun ? { activeRun } : {}) }) }));
}

test('UI12: model routing and operator notices do not occupy the two-line dock', () => {
  const catalog: WorkerModelCatalog = { enabled: true, defaultModel: 'claude-opus-5-5', models: [{ provider: 'anthropic', id: 'claude-opus-5-5' }] } as WorkerModelCatalog;
  const locked = { runId: 'r', phase: 'running', frozenInput: { intent: 'x' }, cancelSummary: { requested: false }, workerAcceptance: { narrowingOverridden: true, models: [{ provider: 'anthropic', id: 'm-locked' }] } } as unknown as Run;
  for (const patch of [{ workerModels: catalog }, { workerModels: catalog, workerModel: 'anthropic/claude-opus-5-5' }, {}]) {
    assert.doesNotMatch(renderDock(patch, locked), /路由：|只用|运维已锁定/);
    assert.match(renderDock(patch, locked), /对着：当前轮/);
  }
});

// P7 (consolidation D5) — typed text wins and is trimmed; a blank draft with inputs sends a sentence that
// names every input; a blank draft without inputs sends nothing. The dock is the only intent input.
test('P7: reference-only sends name their inputs, blank drafts without inputs never send, typed text wins (property)', () => {
  const rng = random(707);
  const blanks = ['', ' ', '  \n', '\t', '\u3000', ' \n\t\u3000 '];
  const words = ['保留庭院', '  立面比例 ', '\n加高两层\n', 'x'];
  const roles = ['read', 'edit', 'output'] as const;
  for (let index = 0; index < 2000; index++) {
    const text = rng.chance(.5) ? rng.pick(blanks) : `${rng.pick(blanks)}${rng.pick(words)}${rng.pick(blanks)}`;
    const references = Array.from({ length: rng.int(3) }, (_, n) => `参考${n}.png`);
    const documents = Array.from({ length: rng.int(3) }, (_, n) => ({ entryId: `e${n}`, label: `文档${n}.3dm`, role: rng.pick(roles), target: {} }) as unknown as ConversationDocument);
    const intent = dockIntent(text, documents, references);
    if (text.trim()) assert.equal(intent, text.trim(), 'typed text is sent trimmed and nothing is added to it');
    else if (!references.length && !documents.length) assert.equal(intent, '', 'a blank draft without inputs sends nothing');
    else {
      assert.ok(intent.trim().length > 0, 'an inputs-only send has intent text');
      for (const name of references) assert.ok(intent.includes(name), `${name} is named`);
      for (const document of documents) assert.ok(intent.includes(document.label), `${document.label} is named`);
    }
  }
  const sendDisabled = (markup: string) => /<button[^>]*class="aimo-dock-submit-btn[^"]*"[^>]*disabled=""/.test(markup);
  const reference = { cardId: 'c', artifactRef: { artifactId: 'art', version: 3 }, pageId: 'page-2', position: { x: 0, y: 0 }, width: 1, height: 1, rotation: 0, label: '场地.pdf' };
  assert.equal(sendDisabled(renderToStaticMarkup(h(TooltipProvider, { children: h(DialogueDock, { controller: new DesignCanvasController(new ApiClient(), 'p', 'b'), area: area() }) }))), true, 'nothing to send');
  const withReference = renderToStaticMarkup(h(TooltipProvider, { children: h(DialogueDock, { controller: new DesignCanvasController(new ApiClient(), 'p', 'b'), area: area({ draft: { ...area().draft, intent: '  ', references: [reference] } }) }) }));
  assert.equal(sendDisabled(withReference), false, 'a reference alone can be sent');
  assert.match(withReference, /场地.pdf/, 'the pill shows the human title');
  assert.doesNotMatch(withReference, /page-2/);
  assert.equal(referenceContext(reference, []), 'v3 · page-2 · 整页 · 0处标记');
  assert.equal(referenceContext({ ...reference, pageId: 'page-1' }, []), 'v3');
});

// UI15 — one decision is sent at most once while its answer is in flight; a conflicting answer is
// refused without a request; failures (timeouts, stale revisions) leave nothing behind but allow a retry.
test('UI15: interleaved duplicate, conflicting, stale and timed-out answers send each decision at most once at a time (property)', async () => {
  for (const seed of [3, 8, 13, 21, 34]) {
    const rng = random(seed), api = new ApiClient(); api.session = session('a');
    const inflight = new Map<string, { settle(ok: boolean): void }>();
    let requests = 0, refreshes = 0, maxConcurrentPerKey = 0;
    api.request = async <T>(operation: string, options?: any) => {
      if (operation !== 'decideTaskAction') throw new Error('unexpected ' + operation);
      const key = `${options.params.id}:${options.params.actionId}:${options.body.expectedRevision}`;
      if (inflight.has(key)) maxConcurrentPerKey = 2;
      requests++;
      return await new Promise<T>((resolve, reject) => inflight.set(key, { settle: ok => { inflight.delete(key); if (ok) resolve({ runId: options.params.id } as T); else reject(rng.chance(.5) ? new ApiFailure(409, { code: 'input_stale', category: 'conflict', message: 'stale', retryPolicy: 'never', traceId: 't' }) : new ApiFailure(0, { code: 'network_unavailable', category: 'transport', message: 'timeout', retryPolicy: 'retry_same_request', traceId: 't' })); } }));
    };
    const controller = new DesignCanvasController(api, 'project', 'board');
    controller.refreshRuns = async () => { refreshes++; };
    const actions = [choice('d1', 1), choice('d1', 2), choice('d2', 1)];
    const answer = (optionId: string) => [{ questionId: 'choice', kind: 'choice' as const, optionId }] as [InputAnswer, ...InputAnswer[]];
    const shown = new Map<string, string>(), settled: Array<Promise<unknown>> = [];
    let successes = 0;
    for (let step = 0; step < 300; step++) {
      if (rng.chance(.6)) {
        const action = rng.pick(actions), option = rng.pick(['a', 'b']), key = `run:${action.actionId}:${action.revision}`;
        const before = requests, wasInflight = inflight.has(key);
        const promise = controller.decideTaskAction('run', action, answer(option));
        const outcome = promise.then(() => 'ok', error => error instanceof Error && /另一项选择/.test(error.message) ? 'refused' : 'failed');
        settled.push(outcome);
        await flush();
        if (wasInflight) {
          assert.equal(requests, before, `seed ${seed}: a second request was sent while ${key} was in flight`);
          if (shown.get(key) !== option) assert.equal(await Promise.race([outcome, Promise.resolve('pending')]), 'refused', `seed ${seed}: a conflicting answer was not refused`);
        } else { assert.equal(requests, before + 1, `seed ${seed}: a new answer was not sent`); shown.set(key, option); }
      } else if (inflight.size) {
        const keys = [...inflight.keys()], key = rng.pick(keys), ok = rng.chance(.5);
        const refreshesBefore = refreshes;
        inflight.get(key)!.settle(ok); await flush();
        if (ok) { successes++; assert.equal(refreshes, refreshesBefore + 1, 'an applied answer refreshes the run once'); }
        else assert.equal(refreshes, refreshesBefore, `seed ${seed}: a refused or lost answer had a side effect`);
        shown.delete(key);
      }
      assert.equal(maxConcurrentPerKey, 0, `seed ${seed}: two requests for one decision were in flight at once`);
    }
    for (const entry of [...inflight.values()]) entry.settle(true);
    await Promise.all(settled);
    assert.ok(successes > 0 && requests > successes, `seed ${seed}: the schedule exercised successes and failures`);
  }
});
