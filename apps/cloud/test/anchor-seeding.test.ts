// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ArtifactRef, CanvasTaskArea, CanvasVisualAction } from '@aimo/contracts';
import { BRIEF_INPUT_LIMITS, briefRequirements, REDRAFT_BRIEF_ANCHORS, type BriefRequirement, type BriefSpec } from '../src/anchor-seeding.js';
import { ANCHOR_MEDIA_TYPE, ANCHOR_SCHEMA, unverifiedAnchorState, type AnchorV1 } from '../src/anchor-entities.js';
import { CanvasTaskAreas } from '../src/canvas/task-areas.js';
import { AiMoSessionService } from '../src/sessions.js';
import { ProjectWorkspace } from '../src/workspace/index.js';
import { id, now } from '../src/store.js';
import { actor, eventually, ManagedPiFactory, serviceAt } from './support/round2.js';
import type { ConversationModelPort } from '../src/conversation-model-port.js';
import { ConversationRuntimeTable } from '../src/durable/conversations-metadata.js';

const sample: BriefSpec[] = [{ name: 'design-brief', content: `## ADDED Requirements
### Requirement: Site capacity
The design SHALL satisfy the site brief.
#### Scenario: Qualitative appearance
- **WHEN** a scheme is drafted
- **THEN** its material is readable
#### Scenario: Building count
- **WHEN** a scheme is drafted
- **THEN** it has exactly 3 buildings
#### Scenario: Floor count
- **WHEN** a scheme is drafted
- **THEN** it has at most 8 floors
` }];

test('only quantified SHALL requirements are drafted and identities count all scenarios', () => {
  const requirements = briefRequirements(sample);
  assert.deepEqual(requirements.map(r => r.anchorId), ['brief:design-brief:2', 'brief:design-brief:3']);
  assert.match(requirements[0]!.text, /SHALL[\s\S]*exactly 3/);
  assert.equal(briefRequirements([{ name: 'ordinary', content: '### Requirement: Nice\nThe building SHOULD have 3 floors.\n#### Scenario: Nice\n- **THEN** it has 3 floors' }]).length, 0);
  assert.equal(briefRequirements([{ name: 'limit', content: '### Requirement: Capacity\nThe building SHALL have at most 8 floors.' }])[0]!.anchorId, 'brief:limit:1');
});

test('property: spec ordering does not affect deterministic brief identities', () => {
  fc.assert(fc.property(fc.integer({ min: 1, max: 50 }), count => {
    const specs = Array.from({ length: count }, (_, index) => ({ name: `brief-${index}`, content: `### Requirement: Count\nThe design SHALL provide ${index + 1} buildings.\n#### Scenario: Result\n- **THEN** its count matches.` }));
    assert.deepEqual(briefRequirements(specs), briefRequirements([...specs].reverse()));
    assert.equal(new Set(briefRequirements(specs).map(r => r.anchorId)).size, count);
  }), { seed: 31033, numRuns: 50 });
});

async function fixture(t: TestContext, specs = structuredClone(sample), failFirst = false) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-anchor-seeding-'));
  let service: AiMoSessionService, drafting = 0, inspections = 0;
  const workspace = new ProjectWorkspace({ projectDirectory: () => directory, ensure: async () => {}, stop: async () => {}, remove: async () => {}, exec: async () => {
    inspections++; return { exitCode: 0, stdout: Buffer.from(JSON.stringify(specs)), stderr: Buffer.alloc(0), timedOut: false };
  } });
  workspace.prepare = async () => {};
  workspace.session = async () => ({ cwd: '/project', guidance: '', tools: [], skills: [] });
  const factory = new ManagedPiFactory(async (_manager, callbacks, context) => {
    drafting++;
    if (failFirst && drafting === 1) throw new Error('Draft model unavailable');
    const source = context.authorizedArtifactRefs[0]!;
    const snapshot = JSON.parse(readFileSync(service.artifacts.path(source), 'utf8')) as { requirements: Array<BriefRequirement & { parentAnchorRef: ArtifactRef | null }> };
    callbacks.delivery!({ deliverable: 'cards', expected: snapshot.requirements.length });
    const refs: ArtifactRef[] = [];
    for (const [index, requirement] of snapshot.requirements.entries()) {
      const requirementRef = { kind: 'artifact' as const, artifactRef: source, locator: `/requirements/${index}/text` };
      const anchor: AnchorV1 = { schemaVersion: ANCHOR_SCHEMA, anchorId: requirement.anchorId, title: requirement.title, kind: 'metric', target: { type: 'rhino.objectCount', query: { names: [requirement.title] } }, constraint: { operator: 'eq', value: 3, unit: '1', sourceRefs: [requirementRef] }, state: unverifiedAnchorState(), projection: null, assetRefs: [{ ref: requirementRef, purpose: 'requirement' }], shared: [], parentAnchorRef: requirement.parentAnchorRef, authors: [{ kind: 'agent', runId: context.runId, toolCallId: id(), at: now() }] };
      refs.push(await callbacks.createVisual!(requirement.title, 'anchor', JSON.stringify(anchor), anchor.authors[0] as Extract<AnchorV1['authors'][number], { kind: 'agent' }>));
    }
    await callbacks.complete(`deliverable: cards\nexpected: ${refs.length}\n\nBrief drafts await confirmation.`, refs);
  });
  service = serviceAt(join(directory, 'data'), factory, true, { projectWorkspace: workspace, experience: false });
  // Unit port isolates seeding from the model; the production runtime is exercised in durable-rows.test.ts.
  const model: ConversationModelPort = { isDurable: () => false, authorize: () => { throw new Error('unused'); }, requireLegacy() {},
    createBackground: async (a, projectId, input, purpose) => service.store.transaction(() => { const conversation = service.createConversation(a, projectId, input); new ConversationRuntimeTable(service.store).insert(conversation.conversationId, { runtime: 'durable-1', frozen: false, durableId: id() }); service.store.put('canvas_background_conversation', conversation.conversationId, { conversationId: conversation.conversationId, projectId, ...purpose }); return conversation; }),
    submitBackground: async (a, conversationId, input) => service.submit(a, conversationId, input),
    submit: async (a, conversationId, input) => service.submit(a, conversationId, input), answer: async () => { throw new Error('unused'); }, resume: async () => { throw new Error('unused'); }, fork: async () => { throw new Error('unused'); } };
  let areas = new CanvasTaskAreas(service, undefined, model);
  const project = service.createProject(actor, 'Brief');
  const area = areas.create(actor, project.projectId, { boardId: project.defaultBoardId, expectedBoardRevision: 0, title: 'Area', clientRequestId: id() });
  t.after(async () => { await service.close(); rmSync(directory, { recursive: true, force: true }); });
  const current = () => service.store.require<CanvasTaskArea>('canvas_task_area', area.areaId);
  const finish = async (status = 'succeeded') => eventually(() => {
    areas.read(actor, area.areaId);
    return service.store.get<{ status: string }>('brief_anchor_seed', project.projectId)?.status === status;
  }, 'brief drafting did not settle');
  const redraft = () => {
    const latest = current(), conversation = service.createConversation(actor, project.projectId, { title: 'Redraft' }), clientRequestId = id();
    const action: CanvasVisualAction = { clientRequestId, conversationId: conversation.conversationId, expectedAreaRevision: latest.revision, expectedWorkingSetRevision: 0, intent: { clientRequestId, intent: REDRAFT_BRIEF_ANCHORS, boardId: latest.boardId, expectedBoardRevision: service.board(actor, latest.boardId).revision, inputArtifactRefs: [], selectionRefs: [], annotations: [] } };
    return { action, submit: () => areas.submitRouted(actor, area.areaId, action) };
  };
  return { get service() { return service; }, get areas() { return areas; }, project, area, factory, specs, get drafting() { return drafting; }, get inspections() { return inspections; }, current, finish, redraft,
    reopen: async () => { await service.close(); service = serviceAt(join(directory, 'data'), factory, false, { projectWorkspace: workspace, experience: false }); areas = new CanvasTaskAreas(service, undefined, model); },
  };
}

test('opening batches missing brief anchors once, publishes unverified agent drafts and caches across restart', async t => {
  const f = await fixture(t);
  for (let i = 0; i < 10; i++) f.areas.read(actor, f.area.areaId);
  await f.finish();
  assert.equal(f.drafting, 1); assert.equal(f.factory.contexts.length, 1);
  assert.deepEqual(f.current().discussionRefs, []);
  assert.equal(new ConversationRuntimeTable(f.service.store).read(f.factory.contexts[0]!.conversationId).runtime, 'durable-1');
  const anchors = f.service.artifacts.list(f.project.projectId).filter(a => a.mediaType === ANCHOR_MEDIA_TYPE);
  assert.equal(anchors.length, 2);
  for (const artifact of anchors) {
    const anchor = JSON.parse(readFileSync(f.service.artifacts.path(artifact), 'utf8')) as AnchorV1;
    assert.deepEqual(anchor.state, unverifiedAnchorState()); assert.equal(anchor.authors[0]!.kind, 'agent');
    assert.match(anchor.anchorId, /^brief:design-brief:[23]$/); assert.ok(anchor.constraint!.sourceRefs.length);
  }
  assert.equal(f.current().placements.filter(p => p.resourceRef.kind === 'artifact').length, 2);
  await f.reopen(); await f.finish();
  assert.equal(f.drafting, 1);
});

test('redrafting uses the existing canvas action and chains unconfirmed anchors; human confirmations are preserved', async t => {
  const f = await fixture(t); await f.finish();
  const originals = f.service.artifacts.list(f.project.projectId).filter(a => a.mediaType === ANCHOR_MEDIA_TYPE);
  const confirmed = JSON.parse(readFileSync(f.service.artifacts.path(originals[0]!), 'utf8')) as AnchorV1;
  confirmed.parentAnchorRef = { artifactId: originals[0]!.artifactId, version: originals[0]!.version };
  f.service.artifacts.createAnchor(f.project.projectId, confirmed.title, JSON.stringify(confirmed), { kind: 'human', principalId: actor.principalId, at: now() });
  const request = f.redraft(), [receipt, duplicate] = await Promise.all([request.submit(), request.submit()]);
  assert.equal(duplicate.receipt.runId, receipt.receipt.runId);
  await f.finish();
  assert.equal(f.drafting, 2);
  const delivered = f.service.runView(actor, receipt.receipt.runId).deliverableRefs!;
  assert.equal(delivered.length, 1);
  const drafted = JSON.parse(readFileSync(f.service.artifacts.path(delivered[0]!), 'utf8')) as AnchorV1;
  assert.notEqual(drafted.anchorId, confirmed.anchorId); assert.ok(drafted.parentAnchorRef);
  assert.deepEqual(drafted.state, unverifiedAnchorState());
  assert.equal((await request.submit()).receipt.runId, receipt.receipt.runId);
});

test('empty or qualitative briefs do not invoke a model; failures wait for a manual redraft', async t => {
  const empty = await fixture(t, [{ name: 'qualitative', content: '### Requirement: Look\nThe design SHALL be readable.\n#### Scenario: Design\n- **THEN** it looks clear.' }]);
  await empty.finish('empty'); assert.equal(empty.drafting, 0);
  const failed = await fixture(t, structuredClone(sample), true);
  await failed.finish('failed'); assert.equal(failed.drafting, 1);
  for (let i = 0; i < 5; i++) failed.areas.read(actor, failed.area.areaId);
  await new Promise(resolve => setTimeout(resolve, 30)); assert.equal(failed.drafting, 1);
  await failed.redraft().submit(); await failed.finish(); assert.equal(failed.drafting, 2);
});

test('new quantified scenarios only draft missing logical identities', async t => {
  const f = await fixture(t); await f.finish();
  f.specs[0]!.content += '\n#### Scenario: Area\n- **THEN** it has at least 100 square metres\n';
  await f.finish();
  await eventually(() => { f.areas.read(actor, f.area.areaId); return f.drafting === 2; }, 'new requirement did not start'); await f.finish();
  const last = f.factory.contexts.at(-1)!;
  const source = JSON.parse(readFileSync(f.service.artifacts.path(last.authorizedArtifactRefs[0]!), 'utf8'));
  assert.deepEqual(source.requirements.map((r: BriefRequirement) => r.anchorId), ['brief:design-brief:4']);
});

test('real inputs: an uploaded text brief is drafted with its sentence; an unchanged brief keeps the cache', async t => {
  const f = await fixture(t, []);
  f.service.artifacts.createManaged(f.project.projectId, undefined, 'brief.md', '# 任务书\n- 容积率不大于 3.5\n- 风格现代', 'file', 'text/markdown', [], actor.principalId);
  await f.finish();
  assert.equal(f.drafting, 1);
  const source = f.factory.contexts[0]!.authorizedArtifactRefs[0]!;
  const snapshot = JSON.parse(readFileSync(f.service.artifacts.path(source), 'utf8')) as { requirements: Array<BriefRequirement> };
  assert.deepEqual(snapshot.requirements.map(r => r.text), ['容积率不大于 3.5']);
  assert.match(snapshot.requirements[0]!.anchorId, /^brief:input:/);
  assert.equal(snapshot.requirements[0]!.source?.kind, 'artifact');
  for (let i = 0; i < 5; i++) f.areas.read(actor, f.area.areaId);
  await new Promise(resolve => setTimeout(resolve, 30)); assert.equal(f.drafting, 1);
});

test('real inputs are fingerprinted from immutable refs before reading; unchanged reads reuse the extraction; uploads are capped', async t => {
  const f = await fixture(t, []);
  const brief = f.service.artifacts.createManaged(f.project.projectId, undefined, 'brief.md', '# 任务书\n- 容积率不大于 3.5', 'file', 'text/markdown', [], actor.principalId);
  await f.finish();
  assert.equal(f.drafting, 1);
  const before = f.service.store.get<{ fingerprint: string }>('brief_anchor_seed', f.project.projectId)!.fingerprint;
  // The upload's bytes are gone, but its exact version is unchanged: reads reuse the extraction and never touch the file.
  rmSync(f.service.artifacts.path(brief));
  for (let i = 0; i < 5; i++) { f.areas.read(actor, f.area.areaId); await new Promise(resolve => setTimeout(resolve, 5)); }
  await new Promise(resolve => setTimeout(resolve, 30));
  const after = f.service.store.get<{ fingerprint: string; status: string }>('brief_anchor_seed', f.project.projectId)!;
  assert.equal(after.fingerprint, before); assert.equal(after.status, 'succeeded'); assert.equal(f.drafting, 1);

  const g = await fixture(t, []);
  for (let i = 0; i < BRIEF_INPUT_LIMITS.files + 8; i++) g.service.artifacts.createManaged(g.project.projectId, undefined, `brief-${i}.md`, `- 建筑高度不超过 ${i + 10} 米`, 'file', 'text/markdown', [], actor.principalId);
  await g.finish();
  const source = g.factory.contexts[0]!.authorizedArtifactRefs[0]!;
  const snapshot = JSON.parse(readFileSync(g.service.artifacts.path(source), 'utf8')) as { requirements: Array<BriefRequirement> };
  assert.equal(snapshot.requirements.length, BRIEF_INPUT_LIMITS.files, 'at most the capped number of files is read');
});
