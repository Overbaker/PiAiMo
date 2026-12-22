// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_ACTIVE_SCENES, registerSceneRenderer, SceneContextBudget, sceneRenderer, SceneSession, visibilityGate, type SceneMount, type SceneRenderer, type SceneRequest, type SceneSink, type SceneState } from '../src/design-canvas/scene-renderer.js';

/** A renderer that records every mount and lets the test settle loads in any order. */
function fakeRenderer() {
  const mounts: Array<{ request: SceneRequest; sink: SceneSink<string>; unmounts: number; card: number }> = [];
  let live = 0, peak = 0;
  const renderer: SceneRenderer<string> = {
    kind: 'three-3d',
    mount(host, request, sink): SceneMount {
      const record = { request, sink, unmounts: 0, card: (host as unknown as { card: number }).card };
      mounts.push(record); live++; peak = Math.max(peak, live);
      return { snapshot: () => `frame:${request.token}`, unmount: () => { if (++record.unmounts === 1) live--; } };
    },
  };
  return { renderer, mounts, get live() { return live; }, get peak() { return peak; } };
}
const host = (card: number) => ({ card }) as unknown as HTMLElement;
const resource = (id: string, version: number) => ({ id, version, read: async () => new ArrayBuffer(0) });
const activation = (id: string, version: number) => ({ resource: resource(id, version), size: { width: 200, height: 140 }, detailLevel: 'detail' as const });
const random = (seed: number) => () => (seed = seed * 16807 % 2147483647) / 2147483647;

test('the pixi-2d renderer is reserved: resolving it reports unavailable and never claims a context', () => {
  const lookup = sceneRenderer('pixi-2d');
  assert.equal(lookup.available, false);
  assert.match((lookup as { message: string }).message, /PixiJS/);
  assert.equal(sceneRenderer('three-3d').available, true);
  const budget = new SceneContextBudget(), states: SceneState[] = [];
  const session = new SceneSession({ kind: 'pixi-2d', budget, onState: state => states.push(state) });
  assert.equal(session.activate(host(0), activation('plan', 1)), 0);
  assert.equal(budget.active, 0);
  assert.equal(states.at(-1)?.phase, 'unavailable');
});

test('UI10: the budget evicts the oldest unpinned lease first and a released lease frees its slot once', () => {
  const budget = new SceneContextBudget(), evicted: number[] = [];
  const handles = Array.from({ length: 6 }, (_, index) => budget.claim(() => evicted.push(index), { pinned: index === 0 }));
  assert.equal(MAX_ACTIVE_SCENES, 4);
  assert.deepEqual(evicted, [1, 2], 'the pinned inspector view outlives older cards');
  assert.equal(budget.active, 4);
  handles[3]!(); handles[3]!();
  assert.equal(budget.active, 3);
  budget.claim(() => evicted.push(6));
  assert.deepEqual(evicted, [1, 2]);
  for (let index = 0; index < 3; index++) budget.claim(() => undefined);
  assert.deepEqual(evicted, [1, 2, 4, 5, 6], 'oldest first; the pinned view goes only once no card is left');
});

test('UI10/UI14: randomized activate, release, version change, viewport exit and unmount never exceed four contexts or deliver stale results', () => {
  const fake = fakeRenderer(), restore = registerSceneRenderer(fake.renderer);
  try {
    const next = random(11), budget = new SceneContextBudget();
    type Card = { card: number; version: number; disposed: boolean; delivered: Array<{ token: number; access: string }>; session: SceneSession<string> };
    const open = (card: Card) => { card.session = new SceneSession<string>({ kind: 'three-3d', budget, onState: () => assert.equal(card.disposed, false, 'no state after unmount'), onReady: access => card.delivered.push({ token: card.session.token!, access }) }); };
    const cards: Card[] = Array.from({ length: 12 }, (_, card) => { const value = { card, version: 1, disposed: false, delivered: [] } as unknown as Card; open(value); return value; });
    for (let step = 0; step < 5000; step++) {
      const card = cards[Math.floor(next() * cards.length)]!, roll = next();
      if (card.disposed) {
        if (roll < .2) { card.disposed = false; card.version++; open(card); }
      } else if (roll < .3) card.session.activate(host(card.card), activation(`m${card.card}`, card.version));
      else if (roll < .4) card.session.release(next() < .5 ? 'stopped' : 'viewport');
      else if (roll < .5) { card.version++; if (card.session.active) card.session.activate(host(card.card), activation(`m${card.card}`, card.version)); }
      else if (roll < .55) { card.session.dispose(); card.disposed = true; }
      else {
        // Settle a random earlier load, possibly long superseded, as ready or failed.
        const mount = fake.mounts[Math.floor(next() * fake.mounts.length)];
        if (mount) { if (roll < .9) mount.sink.ready(`scene:${mount.request.token}`); else mount.sink.failed('broken'); mount.sink.changed(); }
      }
      assert.ok(fake.live <= MAX_ACTIVE_SCENES, `step ${step}: ${fake.live} live contexts`);
      assert.equal(budget.active, fake.live, 'every lease is a live mount and vice versa');
      for (const other of cards) if (!other.disposed && other.session.active) {
        const mount = fake.mounts.find(value => value.request.token === other.session.token)!;
        assert.equal(mount.unmounts, 0); assert.equal(mount.request.signal.aborted, false);
        assert.equal(mount.request.resource.version, other.version, 'the live load is for the current version');
      }
    }
    for (const card of cards) for (const { token, access } of card.delivered) {
      assert.equal(access, `scene:${token}`, 'a ready result reaches only the request that produced it');
      assert.equal(fake.mounts.find(value => value.request.token === token)!.card, card.card);
    }
    for (const mount of fake.mounts) {
      const owner = cards[mount.card]!, live = !owner.disposed && owner.session.token === mount.request.token;
      assert.equal(mount.unmounts, live ? 0 : 1, 'every superseded mount is released exactly once');
      assert.equal(mount.request.signal.aborted, !live);
    }
    for (const card of cards) card.session.dispose();
    assert.equal(fake.live, 0, 'unmounting every card frees every context');
    assert.equal(budget.active, 0);
    assert.equal(fake.peak, MAX_ACTIVE_SCENES, 'the run actually reached the ceiling');
  } finally { restore(); }
});

test('UI14: a load that settles after version change, release or eviction is discarded; the snapshot survives release', () => {
  const fake = fakeRenderer(), restore = registerSceneRenderer(fake.renderer);
  try {
    const budget = new SceneContextBudget(1), states: SceneState[] = [], ready: string[] = [];
    const session = new SceneSession<string>({ kind: 'three-3d', budget, onState: state => states.push(state), onReady: access => ready.push(access) });
    const first = session.activate(host(0), activation('m', 1));
    const second = session.activate(host(0), activation('m', 2));
    fake.mounts[0]!.sink.ready('v1');
    assert.deepEqual(ready, [], 'the version 1 result arrived after rebinding to version 2');
    assert.equal(fake.mounts[0]!.unmounts, 1);
    fake.mounts[1]!.sink.ready('v2');
    assert.deepEqual(ready, ['v2']);
    assert.deepEqual(states.at(-1), { phase: 'ready', token: second, version: 2 });
    assert.ok(second > first);
    session.release('viewport');
    assert.deepEqual(states.at(-1), { phase: 'released', reason: 'viewport', snapshot: `frame:${second}` });
    fake.mounts[1]!.sink.ready('late'); fake.mounts[1]!.sink.failed('late');
    assert.deepEqual(ready, ['v2']);
    session.activate(host(0), activation('m', 2));
    const other = new SceneSession<string>({ kind: 'three-3d', budget, onState: () => undefined });
    other.activate(host(1), activation('n', 1));
    assert.equal((states.at(-1) as { reason?: string }).reason, 'evicted');
    fake.mounts[2]!.sink.ready('evicted');
    assert.deepEqual(ready, ['v2']);
    other.dispose(); session.dispose();
    assert.equal(fake.live, 0);
  } finally { restore(); }
});

test('a failed load releases its context and reports the failure; a renderer that throws on mount does too', () => {
  const fake = fakeRenderer(), restore = registerSceneRenderer(fake.renderer);
  try {
    const budget = new SceneContextBudget(), states: SceneState[] = [];
    const session = new SceneSession<string>({ kind: 'three-3d', budget, onState: state => states.push(state) });
    session.activate(host(0), activation('m', 1));
    fake.mounts[0]!.sink.failed('模型下载失败。');
    assert.deepEqual(states.at(-1), { phase: 'failed', message: '模型下载失败。', snapshot: `frame:${fake.mounts[0]!.request.token}` });
    assert.equal(budget.active, 0); assert.equal(fake.live, 0);
  } finally { restore(); }
  const throwing = registerSceneRenderer({ kind: 'three-3d', mount: () => { throw new Error('no WebGL'); } });
  try {
    const budget = new SceneContextBudget(), states: SceneState[] = [];
    const session = new SceneSession({ kind: 'three-3d', budget, onState: state => states.push(state) });
    assert.equal(session.activate(host(0), activation('m', 1)), 0);
    assert.equal(states.at(-1)?.phase, 'failed'); assert.equal(budget.active, 0);
  } finally { throwing(); }
});

test('viewport visibility is debounced so fast panning neither releases nor rebuilds a context', () => {
  let now = 0; const timers: Array<{ at: number; run: () => void; live: boolean }> = [];
  const clock = { set: (run: () => void, ms: number) => { const timer = { at: now + ms, run, live: true }; timers.push(timer); return timer; }, clear: (timer: unknown) => { (timer as { live: boolean }).live = false; } };
  const advance = (ms: number) => { now += ms; for (const timer of timers) if (timer.live && timer.at <= now) { timer.live = false; timer.run(); } };
  const changes: boolean[] = [], gate = visibilityGate(400, visible => changes.push(visible), clock);
  for (let pass = 0; pass < 20; pass++) { gate.update(false); advance(100); gate.update(true); advance(100); }
  assert.deepEqual(changes, [], 'flicking through the viewport is ignored');
  gate.update(false); advance(399); assert.deepEqual(changes, []);
  advance(1); assert.deepEqual(changes, [false]);
  gate.update(false); advance(1000); assert.deepEqual(changes, [false], 'no repeated release');
  gate.update(true); advance(400); assert.deepEqual(changes, [false, true]);
  gate.update(false); gate.cancel(); advance(1000); assert.deepEqual(changes, [false, true], 'cancel on unmount');
});
