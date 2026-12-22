// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, ftruncateSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConversationRecord } from '../src/records.js';
import { cleanupForkStaging, FORK_SNAPSHOT_LIMIT, installFork, readSourceSnapshot, selectForkLeaf } from '../src/fork-transcripts.js';
import { projectTranscript } from '../src/pi.js';
import { branchPath, parseTranscript, type TranscriptEntry } from '../src/transcript-boundaries.js';
import { CloudError, id } from '../src/store.js';
import { actor, eventually, newTask, serviceAt } from './support/round2.js';
import { textOnlyPi } from './support/text-only-pi.js';

const refused = (code: string) => (error: unknown) => error instanceof CloudError && error.error.code === code;
const hash = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');

test('a mid-chain fork copies exactly the source path up to the sealed run and never writes the source', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-pi-fork-'));
  const service = serviceAt(join(directory, 'data'), await textOnlyPi(directory), true);
  try {
    const task = newTask(service), conversationId = task.conversation.conversationId;
    const first = service.submit(actor, conversationId, task.intent);
    await eventually(() => service.getRun(actor, first.runId).run.phase === 'terminal', 'first run');
    const second = service.submit(actor, conversationId, { ...task.intent, clientRequestId: id(), intent: 'Later request.' });
    await eventually(() => service.getRun(actor, second.runId).run.phase === 'terminal', 'second run');

    const source = service.store.require<ConversationRecord>('conversation', conversationId).transcriptPath, before = hash(source);
    const snapshot = readSourceSnapshot(source), path = branchPath(snapshot.entries);
    const leaf = path[selectForkLeaf(path, first.runId, true)]!;
    assert.equal(leaf.id, service.getRun(actor, first.runId).run.transcriptBoundary!.endEntryId);
    const destination = join(directory, 'data', 'transcripts', 'branch.jsonl');
    const origin = { sourceConversationId: conversationId, sourceRunId: first.runId, boundaryEntryId: leaf.id, destinationConversationId: 'branch' };
    installFork(source, snapshot, leaf.id, destination, join(directory, 'data'), origin);

    assert.equal(hash(source), before, 'the source transcript is byte-identical');
    const branch = parseTranscript(readFileSync(destination, 'utf8')), branchEntries = branchPath(branch.entries);
    assert.equal(branch.header.parentSession, source);
    assert.notEqual(branch.header.id, snapshot.header.id);
    const inherited = branchEntries.slice(0, -1), marker = branchEntries.at(-1)!;
    assert.deepEqual(inherited.map(entry => entry.id), path.slice(0, path.indexOf(leaf) + 1).map(entry => entry.id), 'inherited entries are the selected path');
    assert.deepEqual({ type: marker.type, customType: marker.customType, data: marker.data }, { type: 'custom', customType: 'aimo.fork', data: origin });
    assert.ok(!JSON.stringify(inherited).includes(second.runId), 'the later run is absent');
    const sourceHistory = projectTranscript(source).filter(message => message.runId === first.runId);
    assert.deepEqual(projectTranscript(destination).map(message => message.messageId), sourceHistory.map(message => message.messageId), 'history round-trips with the same message ids');
    assert.deepEqual(readdirSync(join(directory, 'data', 'transcripts')).filter(name => name.startsWith('.fork-') || name.endsWith('.tmp')), []);
    assert.throws(() => installFork(source, snapshot, leaf.id, destination, join(directory, 'data'), origin), refused('fork_persistence_failed'));
  } finally { await service.close(); rmSync(directory, { recursive: true, force: true }); }
});

function transcript() {
  const entries: TranscriptEntry[] = [];
  const add = (entry: Omit<TranscriptEntry, 'id' | 'parentId'>) => { entries.push({ ...entry, id: `e${entries.length.toString().padStart(7, '0')}`, parentId: entries.at(-1)?.id ?? null }); return entries.length - 1; };
  return {
    entries,
    start: (runId: string) => add({ type: 'custom', customType: 'aimo.run', data: { runId } }),
    end: (runId: string) => add({ type: 'custom', customType: 'aimo.run_end', data: { runId } }),
    user: () => add({ type: 'message', message: { role: 'user', content: 'go' } }),
    call: (callId: string) => add({ type: 'message', message: { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id: callId }] } }),
    result: (toolCallId: string) => add({ type: 'message', message: { role: 'toolResult', toolCallId } }),
    stop: () => add({ type: 'message', message: { role: 'assistant', stopReason: 'stop', content: [] } }),
  };
}

test('fork cut points follow the recorded boundary and never include an unfinished tool exchange', () => {
  const t = transcript();
  t.start('done'); t.user(); const doneTurn = t.stop(); const doneEnd = t.end('done');
  t.start('legacy'); t.user(); t.stop();
  t.start('running'); t.user(); t.call('a'); t.result('a'); const runningTurn = t.stop(); t.user(); t.call('b');
  const path = branchPath(t.entries);
  assert.equal(selectForkLeaf(path, 'done', true), doneEnd);
  assert.throws(() => selectForkLeaf(path, 'legacy', true), refused('fork_boundary_unknown'));
  assert.equal(selectForkLeaf(path, 'running', false), runningTurn, 'a pending call after the last complete turn is excluded');
  assert.ok(doneTurn < runningTurn);

  const early = transcript(); early.start('prior'); early.user(); const priorTurn = early.stop(); early.end('prior'); early.start('fresh'); early.user(); early.call('x');
  assert.equal(selectForkLeaf(branchPath(early.entries), 'fresh', false), priorTurn, 'a run without its own complete turn forks at the latest earlier turn');
  const nothing = transcript(); nothing.start('only'); nothing.user(); nothing.call('y');
  assert.throws(() => selectForkLeaf(branchPath(nothing.entries), 'only', false), refused('fork_no_complete_turn'));
  const open = transcript(); open.start('open'); open.user(); open.call('z'); open.end('open');
  assert.throws(() => selectForkLeaf(branchPath(open.entries), 'open', true), refused('fork_boundary_incomplete'));
});

test('snapshots read a stable prefix, reject oversized sources and leave concurrent appends to the writer', () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-fork-snapshot-'));
  try {
    const file = join(directory, 'source.jsonl'), header = JSON.stringify({ type: 'session', version: 3, id: 's' });
    const entry = JSON.stringify({ type: 'custom', id: 'a', parentId: null, customType: 'aimo.run', data: { runId: 'r' } });
    writeFileSync(file, `${header}\n${entry}\n{"type":"message","id":"b"`);
    const snapshot = readSourceSnapshot(file);
    appendFileSync(file, ',"parentId":"a"}\n');
    assert.equal(snapshot.entries.length, 1, 'a torn record being written is not part of the snapshot');
    assert.equal(parseTranscript(readFileSync(file, 'utf8')).entries.length, 2, 'the writer continues unaffected');

    const large = join(directory, 'large.jsonl'), fd = openSync(large, 'w'); ftruncateSync(fd, FORK_SNAPSHOT_LIMIT + 1); closeSync(fd);
    assert.throws(() => readSourceSnapshot(large), refused('fork_snapshot_too_large'));

    const transcripts = join(directory, 'transcripts'); mkdirSync(join(transcripts, '.fork-abc'), { recursive: true });
    writeFileSync(join(transcripts, 'x.jsonl.tmp'), ''); writeFileSync(join(transcripts, 'kept.jsonl'), '');
    cleanupForkStaging(transcripts);
    assert.deepEqual(readdirSync(transcripts), ['kept.jsonl']);
    assert.ok(existsSync(join(transcripts, 'kept.jsonl')));
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('a branch without any assistant message is still installed', () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-fork-quiet-'));
  try {
    const t = transcript(); t.start('failed'); t.user(); const end = t.end('failed');
    const source = join(directory, 'source.jsonl');
    writeFileSync(source, [{ type: 'session', version: 3, id: 'source', timestamp: '2026-09-28T00:00:00.000Z', cwd: directory }, ...t.entries].map(value => JSON.stringify(value)).join('\n') + '\n');
    const snapshot = readSourceSnapshot(source), path = branchPath(snapshot.entries);
    assert.equal(selectForkLeaf(path, 'failed', true), end);
    const destination = join(directory, 'transcripts', 'branch.jsonl');
    installFork(source, snapshot, path[end]!.id, destination, directory, { sourceConversationId: 'c', sourceRunId: 'failed', boundaryEntryId: path[end]!.id, destinationConversationId: 'branch' });
    const branch = parseTranscript(readFileSync(destination, 'utf8'));
    assert.deepEqual(branchPath(branch.entries).map(entry => entry.customType ?? entry.message?.role), ['aimo.run', 'user', 'aimo.run_end', 'aimo.fork']);
    assert.equal(branch.header.parentSession, source);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
