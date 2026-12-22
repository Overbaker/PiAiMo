// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CanvasTaskArea, CanvasTaskAreaUpdate, CanvasVisualAction, RunLineage } from '@aimo/contracts';
import { AiMoSessionService } from '../src/sessions.js';
import { credentialHash } from '../src/auth.js';
import { CanvasTaskAreas, taskPosition } from '../src/canvas/task-areas.js';
import { CloudError, id } from '../src/store.js';
import type { ConversationRecord, RunRecord } from '../src/records.js';
import { branchPath, parseTranscript } from '../src/transcript-boundaries.js';
import { continuationChain, continues } from '../src/continuation-evidence.js';
import { eventually } from './support/round2.js';
import { textOnlyPi } from './support/text-only-pi.js';

const denied = (code: string) => (error: unknown) => error instanceof CloudError && error.error.code === code;
const hash = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');

async function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-continuation-'));
  const service = new AiMoSessionService({ dataDirectory: join(directory, 'data'), initialize: true, publicUrl: 'http://localhost', accounts: [{ principalId: 'owner', accountName: 'owner', displayName: 'Owner', credentialHash: credentialHash('fixture') }], piFactory: await textOnlyPi(directory) });
  const areas = new CanvasTaskAreas(service);
  t.after(async () => { await service.close(); rmSync(directory, { recursive: true, force: true }); });
  const login = service.auth.login('owner', 'fixture'), actor = service.auth.authenticate('aimo_session=' + login.sessionId, undefined);
  const project = service.createProject(actor, 'Canvas');
  const conversation = service.createConversation(actor, project.projectId, { title: 'Design' });
  let area = areas.create(actor, project.projectId, { boardId: project.defaultBoardId, expectedBoardRevision: 0, title: 'Area', clientRequestId: 'initial' });
  const current = () => (area = service.store.require<CanvasTaskArea>('canvas_task_area', area.areaId));
  const changes = (value: CanvasTaskArea): CanvasTaskAreaUpdate => {
    const { areaId: _id, projectId: _project, boardId: _board, revision, boardRevision, createdAt: _created, updatedAt: _updated, ...fields } = value;
    return { ...fields, expectedRevision: revision, expectedBoardRevision: boardRevision };
  };
  const placementOf = (runId: string) => current().placements.find(value => value.resourceRef.kind === 'task' && value.resourceRef.resourceId === runId)!;
  /** Saves the task input exactly as the canvas does, then submits the visual action that names it. */
  const action = (intent: string, from?: string, requestId = id(), conversationId = from ? service.store.require<RunRecord>('run', from).run.conversationId : conversation.conversationId): CanvasVisualAction => {
    if (from) area = areas.update(actor, current().areaId, { ...changes(current()), draft: { ...current().draft, taskInput: { runId: from, placementId: placementOf(from).placementId } } });
    return { clientRequestId: requestId, expectedAreaRevision: current().revision, expectedWorkingSetRevision: service.getWorkingSet(actor, conversationId).revision, conversationId,
      intent: { clientRequestId: requestId, intent, boardId: area.boardId, expectedBoardRevision: current().boardRevision, inputArtifactRefs: [], selectionRefs: [], annotations: [], ...(from ? { previousRunId: from } : {}) } };
  };
  const run = async (value: CanvasVisualAction) => {
    const accepted = areas.submit(actor, area.areaId, value);
    await eventually(() => service.getRun(actor, accepted.receipt.runId).run.phase === 'terminal', value.intent.intent);
    assert.equal(service.getRun(actor, accepted.receipt.runId).run.outcome, 'succeeded', JSON.stringify(service.getRun(actor, accepted.receipt.runId).run.error));
    current(); return accepted;
  };
  const transcript = (conversationId: string) => service.store.require<ConversationRecord>('conversation', conversationId).transcriptPath;
  return { directory, service, areas, actor, conversation, action, run, current, placementOf, transcript, changes };
}

test('the terminal tail continues its conversation and transcript below its card', async t => {
  const f = await fixture(t);
  const first = await f.run(f.action('First'));
  const before = branchPath(parseTranscript(readFileSync(f.transcript(f.conversation.conversationId), 'utf8')).entries).map(entry => entry.id);
  const continued = await f.run(f.action('Continue', first.receipt.runId));
  const lineage: RunLineage = { sourceRunId: first.receipt.runId, sourceConversationId: f.conversation.conversationId, mode: 'continue', boundaryEntryId: f.service.getRun(f.actor, first.receipt.runId).run.transcriptBoundary!.endEntryId! };
  assert.deepEqual(continued.receipt.lineage, lineage);
  assert.deepEqual(f.service.getRun(f.actor, continued.receipt.runId).run.lineage, lineage);
  assert.equal(continued.receipt.conversationId, f.conversation.conversationId);
  const continuedRun = f.service.getRun(f.actor, continued.receipt.runId).run, firstRun = f.service.getRun(f.actor, first.receipt.runId).run;
  assert.equal(continuedRun.continuationOfRunId, first.receipt.runId, 'the chosen task is the explicit ancestor, whatever the wording');
  assert.equal(continuedRun.chainId, firstRun.chainId);
  assert.equal(f.current().draft.taskInput, undefined, 'the task input is consumed by acceptance');
  assert.deepEqual(f.current().discussionRefs, [f.conversation.conversationId]);
  const after = branchPath(parseTranscript(readFileSync(f.transcript(f.conversation.conversationId), 'utf8')).entries).map(entry => entry.id);
  assert.deepEqual(after.slice(0, before.length), before, 'earlier transcript entries are unchanged');
  const source = f.placementOf(first.receipt.runId), next = f.placementOf(continued.receipt.runId);
  assert.deepEqual(next.position, { x: source.position.x, y: source.position.y + source.height + 60 });
});

test('RC5: a turn without an address continues its conversation below the latest turn, not in a new column', async t => {
  const f = await fixture(t);
  const first = await f.run(f.action('First'));
  const second = await f.run(f.action('Second, no address'));
  const source = f.placementOf(first.receipt.runId), next = f.placementOf(second.receipt.runId);
  assert.deepEqual(next.position, { x: source.position.x, y: source.position.y + source.height + 60 }, 'the same continue rule the canvas projects with');
  const other = f.service.createConversation(f.actor, f.current().projectId, { title: 'Other thread' });
  const third = await f.run(f.action('Another thread', undefined, undefined, other.conversationId));
  const opened = f.placementOf(third.receipt.runId);
  assert.equal(opened.position.y, 0, 'a conversation\'s first turn in the area opens a new column');
  assert.ok(opened.position.x >= source.position.x + source.width + 30);
});

test('a mid-chain task forks a new conversation that inherits only its path and the source scope', async t => {
  const f = await fixture(t);
  const first = await f.run(f.action('First'));
  const scope = f.service.getWorkingSet(f.actor, f.conversation.conversationId);
  f.service.updateWorkingSet(f.actor, f.conversation.conversationId, { expectedRevision: scope.revision, routingMode: 'fixed', entries: [], deliveryMode: 'rhino_geometry' });
  const later = await f.run(f.action('Later'));
  const sourceTranscript = f.transcript(f.conversation.conversationId), sourceHash = hash(sourceTranscript);

  const request = f.action('Branch', first.receipt.runId), forked = await f.run(request);
  assert.equal(forked.receipt.lineage?.mode, 'fork');
  const branchId = forked.receipt.conversationId;
  assert.notEqual(branchId, f.conversation.conversationId);
  assert.deepEqual(f.current().discussionRefs, [f.conversation.conversationId, branchId], 'the branch joins the area as another discussion thread');
  assert.equal(hash(sourceTranscript), sourceHash, 'the source transcript is untouched');
  const branch = f.service.conversation(f.actor, branchId);
  assert.deepEqual(branch.forkedFrom && { ...branch.forkedFrom, createdAt: '' }, { sourceConversationId: f.conversation.conversationId, sourceRunId: first.receipt.runId, boundaryEntryId: forked.receipt.lineage!.boundaryEntryId, createdAt: '' });
  const runIds = new Set(branch.messages.map(message => message.runId));
  assert.ok(runIds.has(first.receipt.runId) && runIds.has(forked.receipt.runId), 'inherited and own history are both projected');
  assert.ok(!runIds.has(later.receipt.runId), 'the later source run is absent');
  assert.ok(!readFileSync(f.transcript(branchId), 'utf8').includes(later.receipt.runId));
  assert.ok(readFileSync(f.transcript(branchId), 'utf8').includes('No target, worker, execution or filesystem authority was inherited'), 'the branch run is told its history grants no authority');
  const forkRun = f.service.store.require<RunRecord>('run', forked.receipt.runId);
  assert.equal(forkRun.run.continuationOfRunId, undefined, 'a branch inherits only its copied transcript, not ledger ancestry');
  assert.equal(forkRun.run.chainId, forked.receipt.runId);
  assert.deepEqual(continuationChain(f.service.store.all<RunRecord>('run'), forkRun).map(run => run.run.runId), [forked.receipt.runId], 'no source task enters the branch chain');
  assert.equal(continues(forkRun), false);
  const copied = f.service.getWorkingSet(f.actor, branchId);
  assert.deepEqual({ revision: copied.revision, routingMode: copied.routingMode, deliveryMode: copied.deliveryMode }, { revision: 0, routingMode: 'fixed', deliveryMode: 'rhino_geometry' });
  const source = f.placementOf(first.receipt.runId), next = f.placementOf(forked.receipt.runId);
  assert.deepEqual(next.position, { x: Math.max(source.position.x + source.width, f.placementOf(later.receipt.runId).position.x + f.placementOf(later.receipt.runId).width) + 30, y: source.position.y });

  assert.deepEqual(f.areas.submit(f.actor, f.current().areaId, request), forked, 'a retried request returns the stored receipt');
  assert.equal(f.service.store.all<ConversationRecord>('conversation').length, 2, 'a retry creates no second branch');
});

test('a finished run left on an earlier branch by a continuation reset still forks along its own branch', async t => {
  const f = await fixture(t);
  const first = await f.run(f.action('First'));
  const resumed = await f.run(f.action('继续'));
  assert.ok(resumed.receipt.runId);
  const forked = f.areas.submit(f.actor, f.current().areaId, f.action('Branch the first task', first.receipt.runId));
  assert.equal(forked.receipt.lineage?.mode, 'fork');
  assert.equal(forked.receipt.lineage?.boundaryEntryId, f.service.getRun(f.actor, first.receipt.runId).run.transcriptBoundary!.endEntryId);
  const branch = readFileSync(f.transcript(forked.receipt.conversationId), 'utf8');
  assert.ok(branch.includes(first.receipt.runId) && !branch.includes(resumed.receipt.runId));
});

test('a running source forks at its latest complete turn without blocking or touching the source', async t => {
  const f = await fixture(t);
  const first = await f.run(f.action('First'));
  const record = f.service.store.require<RunRecord>('run', first.receipt.runId);
  f.service.store.put('run', first.receipt.runId, { ...record, run: { ...record.run, phase: 'running', outcome: null } });
  const accepted = f.areas.submit(f.actor, f.current().areaId, f.action('Branch while running', first.receipt.runId));
  assert.equal(accepted.receipt.lineage?.mode, 'fork');
  assert.equal(accepted.receipt.lineage?.boundaryEntryId, record.run.transcriptBoundary!.lastCompleteTurnEntryId, 'the cut is the last complete turn, not the end marker');
  assert.equal(f.service.getRun(f.actor, first.receipt.runId).run.phase, 'running');
});

test('task inputs are validated against the saved draft, scope and recorded boundaries', async t => {
  const f = await fixture(t);
  const first = await f.run(f.action('First'));
  await f.run(f.action('Later'));
  const mismatched = f.action('Mismatch', first.receipt.runId);
  const { previousRunId: _omitted, ...withoutAncestor } = mismatched.intent;
  assert.throws(() => f.areas.submit(f.actor, f.current().areaId, { ...mismatched, intent: withoutAncestor }), denied('canvas_task_input_changed'));
  const scoped = f.action('Scoped', first.receipt.runId), scope = f.service.getWorkingSet(f.actor, f.conversation.conversationId);
  assert.throws(() => f.areas.submit(f.actor, f.current().areaId, { ...scoped, scope: { expectedRevision: scope.revision, routingMode: 'auto', entries: [] } }), denied('fork_scope_rejected'));
  assert.throws(() => f.areas.update(f.actor, f.current().areaId, { ...f.changes(f.current()), draft: { ...f.current().draft, taskInput: { runId: first.receipt.runId, placementId: 'elsewhere' } } }), denied('canvas_task_source_unavailable'));

  const file = f.transcript(f.conversation.conversationId);
  writeFileSync(file, readFileSync(file, 'utf8').replaceAll('"aimo.run_end"', '"aimo.legacy"'));
  assert.throws(() => f.areas.submit(f.actor, f.current().areaId, f.action('Legacy', first.receipt.runId)), denied('fork_boundary_unknown'));
  assert.equal(f.service.store.all('conversation').length, 1, 'a refused fork leaves no conversation behind');
  writeFileSync(file, readFileSync(file, 'utf8').replace(/"parentId":"[^"]+"/, '"parentId":"missing"'));
  assert.throws(() => f.areas.submit(f.actor, f.current().areaId, f.action('Damaged', first.receipt.runId)), denied('fork_transcript_invalid'));
});

test('a fork whose acceptance rolls back leaves neither a conversation nor a transcript', async t => {
  const f = await fixture(t);
  const first = await f.run(f.action('First'));
  await f.run(f.action('Later'));
  const request = f.action('Branch', first.receipt.runId), put = f.service.store.put.bind(f.service.store);
  f.service.store.put = (bucket, key, value) => { if (bucket === 'canvas_visual_action') throw new Error('receipt failure'); put(bucket, key, value); };
  try { assert.throws(() => f.areas.submit(f.actor, f.current().areaId, request), /receipt failure/); }
  finally { f.service.store.put = put; }
  assert.equal(f.service.store.all('conversation').length, 1);
  assert.deepEqual(readdirSync(join(f.directory, 'data', 'transcripts')).filter(name => !name.startsWith(f.conversation.conversationId)), []);
  assert.equal(f.current().draft.taskInput?.runId, first.receipt.runId, 'the draft still names the task after the rollback');
  assert.ok(existsSync(f.transcript(f.conversation.conversationId)));
  const retried = f.areas.submit(f.actor, f.current().areaId, request);
  assert.equal(retried.receipt.lineage?.mode, 'fork', 'the same request succeeds once the failure is gone');
  assert.equal(f.service.store.all('conversation').length, 2);
});

test('restart removes unpublished fork staging but keeps installed transcripts', async t => {
  const f = await fixture(t);
  const transcripts = join(f.directory, 'data', 'transcripts');
  writeFileSync(join(transcripts, 'crashed.jsonl.tmp'), '{}'); mkdirSync(join(transcripts, '.fork-crashed'));
  writeFileSync(join(transcripts, 'orphan.jsonl'), '');
  await f.service.close();
  const reopened = new AiMoSessionService({ dataDirectory: join(f.directory, 'data'), publicUrl: 'http://localhost', accounts: [{ principalId: 'owner', accountName: 'owner', displayName: 'Owner', credentialHash: credentialHash('fixture') }], piFactory: await textOnlyPi(f.directory) });
  try { assert.deepEqual(readdirSync(transcripts).filter(name => name.includes('crashed') || name === 'orphan.jsonl'), ['orphan.jsonl']); }
  finally { await reopened.close(); }
});

test('property: continuations keep the absolute source column and forks use a new column', () => {
  let seed = 11; const random = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  for (let trial = 0; trial < 300; trial++) {
    const depth = Math.floor(random() * 4), placements = Array.from({ length: depth + 1 }, (_, index) => ({ placementId: `p${index}`, resourceRef: { kind: 'group' as const, resourceId: `g${index}` }, position: { x: Math.round(random() * 2000 - 1000), y: Math.round(random() * 2000 - 1000) }, width: 80 + Math.round(random() * 400), height: 60 + Math.round(random() * 300), collapsed: false, locked: false, ...(index ? { parentPlacementId: `p${index - 1}` } : {}) }));
    const source = placements.at(-1)!, absolute = placements.reduce((sum, value) => ({ x: sum.x + value.position.x, y: sum.y + value.position.y }), { x: 0, y: 0 });
    assert.deepEqual(taskPosition(placements, source, 'continue'), { x: absolute.x, y: absolute.y + source.height + 60 });
    let sumX = 0; const right = Math.max(...placements.map(p => { sumX += p.position.x; return sumX + p.width + 30; }));
    assert.deepEqual(taskPosition(placements, source, 'fork'), { x: right, y: absolute.y });
  }
  assert.throws(() => taskPosition([{ placementId: 'far', resourceRef: { kind: 'group', resourceId: 'g' }, position: { x: 9_999_990, y: 0 }, width: 300, height: 200, collapsed: false, locked: false }], { placementId: 'far', resourceRef: { kind: 'group', resourceId: 'g' }, position: { x: 9_999_990, y: 0 }, width: 300, height: 200, collapsed: false, locked: false }, 'fork'), denied('canvas_task_position_limit'));
});

test('never-prompted sources, failed seeding and failing post-commit listeners leave consistent state', async t => {
  const f = await fixture(t);
  const fresh = f.service.createConversation(f.actor, f.service.store.require<ConversationRecord>('conversation', f.conversation.conversationId).summary.projectId, { title: 'Fresh' });
  const unprompted = (phase: string) => ({ principalId: 'owner', projectId: fresh.projectId, run: { runId: 'unprompted', conversationId: fresh.conversationId, phase } }) as unknown as RunRecord;
  assert.throws(() => f.service.forkConversation(f.actor, unprompted('running')), denied('fork_no_complete_turn'));
  assert.throws(() => f.service.forkConversation(f.actor, unprompted('terminal')), denied('fork_boundary_unknown'));

  const first = await f.run(f.action('First'));
  await f.run(f.action('Later'));
  const transcripts = join(f.directory, 'data', 'transcripts'), before = readdirSync(transcripts).sort();
  const put = f.service.store.put.bind(f.service.store);
  f.service.store.put = (bucket, key, value) => { if (bucket === 'working_set' && key !== f.conversation.conversationId) throw new Error('seed failure'); put(bucket, key, value); };
  try { assert.throws(() => f.areas.submit(f.actor, f.current().areaId, f.action('Branch', first.receipt.runId)), /seed failure/); }
  finally { f.service.store.put = put; }
  assert.deepEqual(readdirSync(transcripts).sort(), before, 'a failure after installation removes the new transcript');

  const emit = f.service.store.events.emit.bind(f.service.store.events);
  f.service.store.events.emit = ((name: string | symbol, ...args: unknown[]) => { if ((args[0] as { type?: string })?.type === 'run.accepted') throw new Error('listener failure'); return emit(name, ...args); }) as typeof emit;
  try { assert.throws(() => f.areas.submit(f.actor, f.current().areaId, f.action('Branch again', first.receipt.runId)), /listener failure/); }
  finally { f.service.store.events.emit = emit; }
  const branch = f.service.store.all<ConversationRecord>('conversation').find(value => value.summary.forkedFrom);
  assert.ok(branch && existsSync(branch.transcriptPath), 'a committed branch keeps its transcript even when a listener fails after commit');
});
