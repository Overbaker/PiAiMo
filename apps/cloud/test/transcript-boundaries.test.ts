// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { branchPath, lastCompleteTurn, parseTranscript, pendingToolCallsAt, rebuildBoundary, runSegment, type TranscriptEntry } from '../src/transcript-boundaries.js';

function builder() {
  const entries: TranscriptEntry[] = []; let next = 0;
  const add = (entry: Omit<TranscriptEntry, 'id' | 'parentId'>, parentId = entries.at(-1)?.id ?? null) => {
    const value = { ...entry, id: (next++).toString(16).padStart(8, '0'), parentId }; entries.push(value); return value.id;
  };
  return {
    entries,
    start: (runId: string) => add({ type: 'custom', customType: 'aimo.run', data: { runId } }),
    end: (runId: string) => add({ type: 'custom', customType: 'aimo.run_end', data: { runId } }),
    user: () => add({ type: 'message', message: { role: 'user', content: 'go' } }),
    guidance: () => add({ type: 'custom_message', customType: 'aimo.continuation' }),
    call: (...ids: string[]) => add({ type: 'message', message: { role: 'assistant', stopReason: 'toolUse', content: ids.map(id => ({ type: 'toolCall', id })) } }),
    result: (toolCallId: string) => add({ type: 'message', message: { role: 'toolResult', toolCallId } }),
    stop: (stopReason = 'stop') => add({ type: 'message', message: { role: 'assistant', stopReason, content: [{ type: 'text', text: 'done' }] } }),
    add,
  };
}

test('a complete turn is a normal stop after every call of its turn has a result', () => {
  const t = builder();
  t.user(); t.call('a', 'b'); t.result('a'); t.stop();
  t.result('b');
  const complete = t.stop();
  for (const reason of ['toolUse', 'length', 'error', 'aborted']) t.stop(reason);
  const path = branchPath(t.entries);
  assert.equal(lastCompleteTurn(path, 4), -1, 'a stop while a call of its turn is pending is not complete');
  assert.equal(path[lastCompleteTurn(path)]!.id, complete, 'toolUse/length/error/aborted never count');
});

test('pairing is scoped to a turn: an aborted turn does not block later turns, but duplicates break a turn', () => {
  const t = builder();
  t.user(); t.call('orphan');
  t.guidance(); const done = t.stop();
  let path = branchPath(t.entries);
  assert.equal(path[lastCompleteTurn(path)]!.id, done, 'a call abandoned by an earlier turn does not block later turns');
  assert.equal(pendingToolCallsAt(path, 1), 1);
  t.user(); t.call('x'); t.result('x'); t.result('x'); t.stop();
  path = branchPath(t.entries);
  assert.equal(path[lastCompleteTurn(path)]!.id, done, 'a duplicated result makes its turn incomplete');
  t.user(); t.call('y'); t.result('stray'); t.result('y'); t.stop();
  path = branchPath(t.entries);
  assert.equal(path[lastCompleteTurn(path)]!.id, done, 'a result without its call makes its turn incomplete');
  t.user(); t.call('z'); t.result('z'); const clean = t.stop();
  path = branchPath(t.entries);
  assert.equal(path[lastCompleteTurn(path)]!.id, clean);
});

test('a run segment spans resume markers and ends at the next run', () => {
  const t = builder();
  const first = t.start('run-1'); t.user(); t.stop();
  t.start('run-1'); t.guidance(); const resumed = t.stop(); const end = t.end('run-1');
  t.start('run-2'); t.user(); t.stop();
  const path = branchPath(t.entries);
  assert.deepEqual(runSegment(path, 'run-1'), { start: 0, end: 7 });
  assert.deepEqual(rebuildBoundary(path, 'run-1'), { startEntryId: first, attempts: 2, lastCompleteTurnEntryId: resumed, endEntryId: end });
  assert.equal(rebuildBoundary(path, 'run-2')!.endEntryId, undefined);
  assert.equal(rebuildBoundary(path, 'missing'), undefined);
});

test('boundaries follow the current branch and ignore abandoned siblings', () => {
  const t = builder();
  t.start('run-1'); const user = t.user(); t.stop();
  t.add({ type: 'custom', customType: 'aimo.run', data: { runId: 'ghost' } }, user);
  const kept = t.add({ type: 'message', message: { role: 'assistant', stopReason: 'stop' } }, user);
  const path = branchPath(t.entries, kept);
  assert.equal(path.length, 3);
  assert.equal(rebuildBoundary(path, 'ghost'), undefined);
  assert.equal(rebuildBoundary(path, 'run-1')!.lastCompleteTurnEntryId, kept);
});

test('property: boundaries are monotonic as a transcript grows', () => {
  let seed = 7; const random = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  for (let trial = 0; trial < 200; trial++) {
    const t = builder(); const runs = ['r0', 'r1', 'r2']; let run = 0, call = 0; const open: string[] = [];
    t.start(runs[0]!);
    let previous: ReturnType<typeof rebuildBoundary>, previousTurn = -1;
    for (let step = 0; step < 40; step++) {
      const roll = random();
      if (roll < .15) t.user(); else if (roll < .3) { const id = `c${call++}`; open.push(id); t.call(id); }
      else if (roll < .45 && open.length) t.result(open.splice(Math.floor(random() * open.length), 1)[0]!);
      else if (roll < .6) t.stop(random() < .7 ? 'stop' : 'aborted');
      else if (roll < .65) t.start(runs[run]!);
      else if (roll < .7 && run < 2) { t.end(runs[run]!); t.start(runs[++run]!); previous = undefined; previousTurn = -1; }
      const path = branchPath(t.entries), boundary = rebuildBoundary(path, runs[run]!)!;
      if (previous) {
        assert.equal(boundary.startEntryId, previous.startEntryId);
        assert.ok(boundary.attempts >= previous.attempts);
      }
      const turn = boundary.lastCompleteTurnEntryId ? path.findIndex(entry => entry.id === boundary.lastCompleteTurnEntryId) : -1;
      assert.ok(turn >= previousTurn, 'the last complete turn never moves backwards');
      if (turn >= 0) assert.equal(pendingToolCallsAt(path, turn), 0);
      previous = boundary; previousTurn = turn;
    }
  }
});

test('parsing ignores a torn final record but rejects malformed complete records', () => {
  const header = JSON.stringify({ type: 'session', version: 3, id: 's' }), entry = JSON.stringify({ type: 'custom', id: 'a', parentId: null, customType: 'aimo.run', data: { runId: 'r' } });
  const parsed = parseTranscript(`${header}\n${entry}\n{"type":"mess`);
  assert.equal(parsed.entries.length, 1); assert.equal(parsed.bytes, Buffer.byteLength(`${header}\n${entry}\n`));
  assert.throws(() => parseTranscript(`${header}\n{"type":\n`));
  assert.throws(() => parseTranscript(`${entry}\n`), /header/);
  assert.throws(() => branchPath([{ type: 'custom', id: 'b', parentId: 'missing' }]), /incomplete/);
});
