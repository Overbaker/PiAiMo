// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { createStoryboardDraft, parseStoryboard, prepareStoryboardSave, projectStoryboard, type StoryboardChapter, type StoryboardRef } from '../src/design-verification/storyboard.js';
import { readStoryboard } from '../src/design-verification/storyboard-reader.js';
import { CloudError } from '../src/store.js';
import type { ProjectFilesHttp } from '../src/workspace/project-files-http.js';
import type { Actor } from '../src/auth.js';
import { createStoryboardResolver } from '../src/design-verification/storyboard-resolver.js';
import { designDigest } from '../src/design-verification/model.js';
import type { DesignBasisReadResult } from '../src/design-verification/basis-reader.js';
import type { DesignBasisSnapshot, DesignCriterion } from '@aimo/contracts';

const criterion: StoryboardRef = { kind: 'criterion', projectId: 'project', id: 'far', version: 'old-definition' };
const decision: StoryboardRef = { kind: 'decision', projectId: 'project', id: 'option-choice', version: 'v1' };
const artifact: StoryboardRef = { kind: 'artifact', projectId: 'project', id: 'massing', version: '1' };
const chapter = (chapterId: string, refs: StoryboardRef[] = [criterion]): StoryboardChapter => ({ chapterId, caption: chapterId, status: 'draft', refs });
const source = (chapters = [chapter('compare')]) => createStoryboardDraft('project', chapters);

test('source format preserves precise identities and generation remains draft', () => {
  const parsed = parseStoryboard('project', source([{ ...chapter('compare'), status: 'confirmed' }]));
  assert.equal(parsed.chapters[0]!.status, 'draft');
  assert.deepEqual(parsed.chapters[0]!.refs, [criterion]);
  assert.deepEqual(parsed.issues, []);
  assert.match(parsed.sourceDigest!, /^sha256:[0-9a-f]{64}$/);
});

test('missing, invalid, duplicated, cross-project and invented state cannot look complete', () => {
  assert.equal(parseStoryboard('project', null).available, false);
  assert.equal(parseStoryboard('other', source()).issues[0]!.code, 'storyboard_project_mismatch');
  assert.equal(parseStoryboard('project', source() + source()).issues[0]!.code, 'storyboard_block_invalid');
  assert.throws(() => source([chapter('same'), chapter('same')]), /unique/);
  assert.throws(() => source([chapter('foreign', [{ ...artifact, projectId: 'other' }])]), /different project/);
  assert.throws(() => source([{ ...chapter('fake'), adoption: 'accepted' } as StoryboardChapter]), /invalid fields/);
  assert.throws(() => source([chapter('unpinned', [{ ...artifact, version: '' }])]), /exact version/);
});

test('historical rationale and evidence stay pinned alongside changed current verification', async () => {
  const current = { criterionId: 'far', definitionDigest: 'new-definition', verdict: 'violated' as const, reasonCode: 'threshold_exceeded', evidenceRefs: ['new-measurement'] };
  const result = await projectStoryboard(parseStoryboard('project', source([chapter('compare', [criterion, decision, artifact])])), async ref => ({ ref, title: ref.id, text: 'Historical FAR <= 3.5', confirmedDecision: ref.kind === 'decision', rationale: ref.kind === 'decision' ? 'Preserve courtyard' : undefined, evidenceRefs: ['old-measurement'] }), new Map([['far', current]]));
  assert.equal(result.chapters[0]!.decisionRationale, 'Preserve courtyard');
  const condition = result.chapters[0]!.references[0]!;
  assert.equal(condition.current, current, 'same current projection object, no narrative-local evaluation');
  assert.equal(condition.changed, true);
  assert.deepEqual(condition.historical!.evidenceRefs, ['old-measurement']);
  assert.equal(condition.historical!.text, 'Historical FAR <= 3.5');
});

test('missing and wrong-version references expose gaps, never substitute current sources', async () => {
  const result = await projectStoryboard(parseStoryboard('project', source([chapter('compare', [criterion, decision])])), async ref => ref.kind === 'decision' ? { ref: { ...ref, version: 'v2' }, title: 'changed', confirmedDecision: true, rationale: 'Wrong rationale' } : undefined, new Map());
  assert.equal(result.chapters[0]!.decisionRationale, undefined);
  assert.equal(result.chapters[0]!.references.filter(entry => entry.issue?.code === 'source_unavailable').length, 2);
  assert.ok(result.chapters[0]!.issues.some(issue => issue.code === 'decision_not_recorded'));
  assert.ok(result.chapters[0]!.issues.some(issue => issue.code === 'current_criterion_unavailable'));
});

test('unconfirmed decisions and claimed chapter confirmation do not invent adoption', async () => {
  const parsed = parseStoryboard('project', source([chapter('compare', [decision])]));
  parsed.chapters[0]!.status = 'confirmed';
  const result = await projectStoryboard(parsed, async ref => ({ ref, title: 'Proposal', rationale: 'Generated preference', confirmedDecision: false }), new Map());
  assert.equal(result.chapters[0]!.decisionRationale, undefined);
  assert.equal(result.chapters[0]!.issues[0]!.code, 'decision_not_recorded');
});

test('foreign references are never resolved and unauthorized references reveal no details', async () => {
  const parsed = parseStoryboard('project', source());
  parsed.chapters[0]!.refs = [{ ...artifact, projectId: 'private' }, decision];
  const seen: string[] = [];
  const projected = await projectStoryboard(parsed, async ref => { seen.push(ref.projectId); throw new Error('secret source details'); }, new Map());
  assert.deepEqual(seen, ['project']);
  assert.ok(!JSON.stringify(projected).includes('secret source details'));
  assert.equal(projected.chapters[0]!.references.every(entry => !entry.historical), true);
});

test('reorder edits preserve source references and unrelated prose; reload preserves order', () => {
  const original = 'User-authored introduction\n\n' + source([chapter('massing', [artifact]), chapter('compare', [criterion, decision])]) + '\nUser-authored conclusion\n';
  const parsed = parseStoryboard('project', original);
  const edits = [{ chapterId: 'compare', caption: 'Comparison first', status: 'confirmed' as const }, { chapterId: 'massing', caption: 'Massing', status: 'draft' as const }];
  const saved = prepareStoryboardSave('project', original, parsed.sourceDigest, edits);
  assert.equal(saved.status, 'ready');
  if (saved.status !== 'ready') return;
  assert.equal(saved.path, 'design/storyboard.md');
  assert.ok(saved.content.startsWith('User-authored introduction\n'));
  assert.ok(saved.content.endsWith('User-authored conclusion\n'));
  const restored = parseStoryboard('project', saved.content);
  assert.deepEqual(restored.chapters.map(entry => entry.chapterId), ['compare', 'massing']);
  assert.deepEqual(restored.chapters[0]!.refs, [criterion, decision]);
  assert.equal(restored.chapters[0]!.status, 'confirmed');
  assert.equal(parsed.chapters[0]!.chapterId, 'massing', 'original model unmodified');
});

test('save conflict retains the draft and rejects removing or duplicating source chapters', () => {
  const original = source([chapter('massing'), chapter('compare')]);
  const parsed = parseStoryboard('project', original);
  const draft = parsed.chapters.map(({ chapterId, caption, status }) => ({ chapterId, caption, status }));
  const conflict = prepareStoryboardSave('project', original + '\nexternal edit', parsed.sourceDigest, draft);
  assert.equal(conflict.status, 'conflict');
  if (conflict.status === 'conflict') assert.deepEqual(conflict.draft, draft);
  assert.equal(prepareStoryboardSave('project', original, parsed.sourceDigest, draft.slice(0, 1)).status, 'invalid');
  assert.equal(prepareStoryboardSave('project', original, parsed.sourceDigest, [draft[0]!, draft[0]!]).status, 'invalid');
});

test('sandbox reader only treats missing file as absent, never unavailable or unauthorized', async () => {
  const actor = {} as Actor;
  const errors = [new CloudError(403, 'project_forbidden', 'auth', 'Denied'), new CloudError(503, 'project_sandbox_unavailable', 'capability', 'Offline')];
  for (const error of errors) {
    const files = { handle: async () => { throw error; } } as unknown as ProjectFilesHttp;
    await assert.rejects(readStoryboard(files, actor, 'project', async () => undefined, new Map()), value => value === error);
  }
  const missing = { handle: async () => { throw new CloudError(404, 'project_path_not_found', 'validation', 'Missing'); } } as unknown as ProjectFilesHttp;
  const absent = await readStoryboard(missing, actor, 'project', async () => undefined, new Map());
  assert.equal(absent.available, false);
  assert.equal(absent.issues[0]!.code, 'storyboard_missing');
});

test('sandbox reader uses fixed narrative path and caller authorization', async () => {
  const actor = {} as Actor;
  const files = { handle: async (operation: string, actualActor: Actor, params: Record<string, string>, query: URLSearchParams) => {
    assert.equal(operation, 'getProjectFileContent');
    assert.equal(actualActor, actor);
    assert.deepEqual(params, { id: 'project' });
    assert.equal(query.get('path'), 'design/storyboard.md');
    return { kind: 'bytes', bytes: Buffer.from(source()), headers: {} };
  } } as unknown as ProjectFilesHttp;
  const result = await readStoryboard(files, actor, 'project', async ref => ({ ref, title: ref.id }), new Map());
  assert.equal(result.available, true);
  assert.equal(result.chapters.length, 1);
});

test('exact resolver authorizes artifact versions and rejects foreign or unsupported source references', async () => {
  const seen: unknown[] = [];
  const resolver = createStoryboardResolver({ actor: {} as Actor, projectId: 'project', files: {} as ProjectFilesHttp,
    basis: { scope: { projectId: 'project', sourceDigest: 'scope' }, criteria: [], sourceRefs: [], issues: [], coverage: 'undefined' },
    artifacts: { authorize: (_actor, ref) => { seen.push(ref); return { projectId: ref.artifactId === 'foreign' ? 'other' : 'project', artifactId: ref.artifactId, version: ref.version, name: 'Massing', availability: 'available' } as never; } },
  });
  assert.equal((await resolver(artifact))!.title, 'Massing');
  assert.deepEqual(seen, [{ artifactId: 'massing', version: 1 }]);
  assert.equal(await resolver({ ...artifact, version: 'latest' }), undefined);
  assert.equal(await resolver({ ...artifact, projectId: 'other' }), undefined);
  assert.equal(await resolver({ ...artifact, id: 'foreign' }), undefined);
  assert.equal(await resolver(decision), undefined, 'no decision receipt means no fabricated rationale');
  assert.equal(await resolver({ kind: 'direction', projectId: 'project', id: '../private', version: 'v1' }), undefined);
});

test('exact resolver checks pinned file identity and exposes historical frozen criterion definition', async () => {
  const content = '### Requirement: FAR\nFAR <= 3.5\n';
  const definition = { criterionId: 'far', requirementId: 'density', definitionDigest: 'old-definition', source: { path: 'openspec/specs/density/spec.md', title: 'FAR', line: 1 }, targets: [{ projectId: 'project' }], method: { kind: 'numeric', threshold: 3.5 } } as unknown as DesignCriterion;
  const basis: DesignBasisReadResult = { scope: { projectId: 'project', sourceDigest: 'scope' }, criteria: [{ ...definition, definitionDigest: 'new-definition', method: { ...definition.method, threshold: 3 } as DesignCriterion['method'] }], sourceRefs: [{ path: definition.source.path, digest: designDigest(content) }], issues: [], coverage: 'complete' };
  let actualContent = content;
  const files = { handle: async () => ({ kind: 'bytes', bytes: Buffer.from(actualContent), headers: {} }) } as unknown as ProjectFilesHttp;
  const resolver = createStoryboardResolver({ actor: {} as Actor, projectId: 'project', files, artifacts: {} as never, basis, historicalCriteria: [definition] });
  assert.match((await resolver(criterion))!.text!, /3.5/);
  const requirement: StoryboardRef = { kind: 'requirement', projectId: 'project', id: 'density', version: designDigest(content) };
  assert.equal((await resolver(requirement))!.text, content);
  actualContent += 'Changed by another writer';
  assert.equal(await resolver(requirement), undefined, 'file races cannot substitute a different source');
});

test('pinned requirement remains readable from accepted input after source edits or archive moves', async () => {
  const historic: DesignBasisSnapshot = { scope: { projectId: 'project', sourceDigest: 'old' }, criteria: [], coverage: 'complete', sourceRefs: [{ path: 'openspec/specs/site/spec.md', digest: 'file-v1' }], requirements: [{ requirementId: 'density', title: 'Original density', text: 'Keep FAR below 3.5 and preserve the courtyard.', source: { path: 'openspec/specs/site/spec.md', line: 1 }, coverage: 'defined', criterionIds: ['far'] }] };
  const current: DesignBasisReadResult = { scope: { projectId: 'project', sourceDigest: 'new' }, criteria: [], coverage: 'undefined', issues: [], sourceRefs: [], requirements: [] };
  const files = { handle: async () => { throw Error('Historical requirements need no current file read'); } } as unknown as ProjectFilesHttp;
  const resolver = createStoryboardResolver({ actor: {} as Actor, projectId: 'project', artifacts: {} as never, files, basis: current, historicalBases: [{ ...historic, scope: { ...historic.scope, projectId: 'foreign' } }, historic] });
  const ref = { kind: 'requirement' as const, projectId: 'project', id: 'density', version: 'file-v1' };
  assert.equal((await resolver(ref))!.text, historic.requirements![0]!.text);
  assert.equal(await resolver({ ...ref, version: 'wrong-version' }), undefined);
  const foreignOnly = createStoryboardResolver({ actor: {} as Actor, projectId: 'project', artifacts: {} as never, files, basis: current, historicalBases: [{ ...historic, scope: { ...historic.scope, projectId: 'foreign' } }] });
  assert.equal(await foreignOnly(ref), undefined);
});

test('archived direction resolves only exact source digest through bounded authorized project reads', async () => {
  const content = 'Preserve courtyard; compare lower density.';
  const seen: string[] = [];
  let truncated = false;
  const files = { handle: async (operation: string, _actor: Actor, params: { id: string }, query: URLSearchParams) => {
    assert.equal(params.id, 'project'); const path = query.get('path')!; seen.push(path);
    if (operation === 'listProjectFiles') return { kind: 'json', value: { path, truncated, entries: [{ name: '2026-10-21-option-a', type: 'directory' }] } };
    if (path === 'openspec/changes/option-a/design.md') throw new CloudError(404, 'project_path_not_found', 'validation', 'Archived');
    return { kind: 'bytes', bytes: Buffer.from(content), headers: {} };
  } } as unknown as ProjectFilesHttp;
  const resolver = createStoryboardResolver({ actor: {} as Actor, projectId: 'project', files, artifacts: {} as never, basis: { scope: { projectId: 'project', sourceDigest: 'basis' }, criteria: [], coverage: 'undefined', issues: [], sourceRefs: [] } });
  const ref = { kind: 'direction' as const, projectId: 'project', id: 'option-a', version: designDigest(content) };
  assert.equal((await resolver(ref))!.text, content);
  assert.deepEqual(seen, ['openspec/changes/option-a/design.md', 'openspec/changes/archive', 'openspec/changes/archive/2026-10-21-option-a/design.md']);
  assert.equal(await resolver({ ...ref, version: 'wrong' }), undefined);
  truncated = true;
  assert.equal(await resolver(ref), undefined);
});
