// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Artifact, ArtifactRef } from '@aimo/contracts';
import {
  ANCHOR_LIMITS,
  ANCHOR_MEDIA_TYPE,
  ANCHOR_SCHEMA,
  anchorPublicationKey,
  canonicalAnchorJson,
  canonicalizeDefinition,
  parseAnchorJson,
  unverifiedAnchorState,
  validateAnchorContent,
  type AnchorAuthor,
  type AnchorTarget,
  type AnchorV1,
  type AnchorValidationContext,
  type AnchorPublicationRecord,
} from '../src/anchor-entities.js';
import { Artifacts } from '../src/artifacts.js';
import { Auth } from '../src/auth.js';
import { CloudError } from '../src/store.js';
import { Store } from '../src/store.js';
import { AiMoSessionService } from '../src/sessions.js';
import { CloudHttp } from '../src/http.js';

const at = '2026-10-14T16:40:00.000Z';
const agent: AnchorAuthor = { kind: 'agent', runId: 'run', toolCallId: 'call', at };
const human: AnchorAuthor = { kind: 'human', principalId: 'owner', at };
const evidence: ArtifactRef = { artifactId: 'evidence', version: 1 };
const source = { kind: 'artifact' as const, artifactRef: evidence };
const targets: Array<[AnchorV1['kind'], AnchorTarget]> = [
  ['metric', { type: 'artifact.scalar', artifactRef: evidence, jsonPointer: '/value', valueType: 'number', unit: '1' }],
  ['metric', { type: 'rhino.objectCount', query: { layers: ['幕墙'] } }],
  ['selection', { type: 'rhino.objects', query: { names: ['构件'], visible: false, userStrings: { 用途: '幕墙' } } }],
  ['region', { type: 'world.aabb', min: [0, 0, 0], max: [1, 2, 3], unit: 'm', match: 'intersects' }],
  ['view', { type: 'rhino.openViewport', viewportName: '透视' }],
];
function anchor(kind: AnchorV1['kind'] = 'metric', target: AnchorTarget = targets[0]![1]): AnchorV1 {
  return structuredClone({
    schemaVersion: ANCHOR_SCHEMA,
    anchorId: 'anchor-1',
    title: '幕墙 · 指标 🌱',
    kind,
    target: structuredClone(target),
    constraint: { operator: 'lte', value: 2.5, unit: '1', sourceRefs: [source] },
    state: {
      ...unverifiedAnchorState(),
      status: 'observed',
      value: 2.48,
      unit: '1',
      observedAt: at,
      sourceRunId: 'run',
      evidenceRefs: [source],
    },
    projection: null,
    assetRefs: [{ ref: source, purpose: 'requirement' }],
    shared: [],
    parentAnchorRef: null,
    authors: [agent],
  });
}
function context(author: AnchorAuthor = agent) {
  const rows = new Map<string, { artifact: Artifact; content: string }>();
  const publications = new Map<string, AnchorPublicationRecord>();
  const add = (ref: ArtifactRef, value: AnchorV1 | string, projectId = 'project', mediaType = ANCHOR_MEDIA_TYPE) => {
    const content = typeof value === 'string' ? value : canonicalAnchorJson(value);
    rows.set(ref.artifactId + ':' + ref.version, {
      artifact: {
        ...ref,
        projectId,
        mediaType,
        name: mediaType === ANCHOR_MEDIA_TYPE ? 'entity.anchor.json' : 'data.json',
        kind: 'json',
        size: Buffer.byteLength(content),
        contentHash: 'sha256:' + 'a'.repeat(64),
        availability: 'available',
        origin: 'generated',
        previewRefs: [],
        parentRefs: [],
        createdAt: at,
      },
      content,
    });
    if (mediaType === ANCHOR_MEDIA_TYPE) {
      const a = typeof value === 'string' ? JSON.parse(value) : value;
      publications.set(ref.artifactId, {
        version: ref.version, anchorId: a.anchorId ?? 'anchor-1', authorsKind: a.authors?.map((author: AnchorAuthor) => author.kind) ?? ['agent'],
        parentAnchorRef: a.parentAnchorRef ?? null, publishedAt: at, channel: 'agent',
      });
    } else publications.delete(ref.artifactId);
  };
  add(evidence, '{}', 'project', 'application/json');
  const ctx: AnchorValidationContext = {
    projectId: 'project',
    author,
    getArtifact: (ref) => {
      const row = rows.get(ref.artifactId + ':' + ref.version);
      if (!row) throw new Error('missing');
      return row.artifact;
    },
    readArtifact: (ref) => rows.get(ref.artifactId + ':' + ref.version)!.content,
    getAnchorPublication: (ref) => publications.get(ref.artifactId),
    resourceExists: (id, version) => id === 'resource' && version === 'generation:1',
  };
  return {
    ctx,
    add,
    rows,
    publications,
    validate: (a: AnchorV1 | string) => validateAnchorContent(typeof a === 'string' ? a : JSON.stringify(a), ctx),
  };
}
const denied = (text?: string) => (error: unknown) =>
  error instanceof CloudError && error.error.code === 'anchor_invalid' && (!text || error.error.message.includes(text));

test('all four kinds and both metric targets accept exact artifact/resource evidence and nullable fields', () => {
  const f = context();
  for (const [kind, target] of targets) {
    const a = anchor(kind, target);
    a.state = unverifiedAnchorState();
    a.constraint = null;
    assert.equal(f.validate(a).kind, kind);
    a.state = { ...anchor().state, value: null, resolvedCount: 0 };
    assert.equal(f.validate(a).state.value, null, 'observed resolution can carry evidence without a scalar value');
    a.assetRefs.push({
      ref: {
        kind: 'resource',
        resourceRef: { resourceId: 'resource', contentVersion: 'generation:1' },
        locator: '/对象',
      },
      purpose: 'context',
    });
    assert.equal(f.validate(a).assetRefs.length, 2);
  }
  for (const mediaType of ['image/svg+xml', 'text/html', 'image/png', 'image/jpeg', 'image/webp']) {
    const a = anchor();
    a.projection = { artifactId: 'projection', version: 2 };
    f.add(a.projection, 'projection', 'project', mediaType);
    assert.deepEqual(f.validate(a).projection, a.projection);
  }
  const failed = anchor();
  failed.state = {
    ...unverifiedAnchorState(),
    status: 'failed',
    observedAt: at,
    error: { code: 'not_found', message: '未找到构件' },
  };
  assert.equal(f.validate(failed).state.status, 'failed');
  for (const value of [true, '通过', 3]) {
    const a = anchor();
    (a.target as any).valueType = typeof value;
    a.constraint = { operator: 'eq', value, unit: null, sourceRefs: [source] };
    a.state.value = value;
    assert.equal(f.validate(a).state.value, value);
  }
});

test('structural and semantic refusal rules do not silently drop fields', () => {
  const mutations: Array<(a: any) => void> = [
    (a) => (a.notes = 'unknown'),
    (a) => delete a.title,
    (a) => (a.title = ''),
    (a) => (a.title = 'a'.repeat(161)),
    (a) => (a.schemaVersion = 'v2'),
    (a) => (a.anchorId = ''),
    (a) => (a.kind = 'selection'),
    (a) => (a.target.type = 'other'),
    (a) => (a.target.extra = 1),
    (a) => (a.target.jsonPointer = '/~2'),
    (a) => (a.target.valueType = 'object'),
    (a) => (a.target.artifactRef.version = 0),
    (a) => (a.constraint.extra = 1),
    (a) => (a.constraint.operator = 'other'),
    (a) => (a.constraint.value = '2.5'),
    (a) => {
      a.constraint.operator = 'between';
      a.constraint.value = [3, 2];
    },
    (a) => {
      a.constraint.operator = 'between';
      a.constraint.value = [0, 1, 2];
    },
    (a) => {
      a.constraint.operator = 'between';
      a.constraint.value = [0, true];
    },
    (a) => (a.constraint.sourceRefs = []),
    (a) => (a.constraint.sourceRefs = Array(17).fill(source)),
    (a) => (a.constraint.unit = 1),
    (a) => {
      a.constraint.operator = 'eq';
      a.constraint.value = true;
    },
    (a) => (a.constraint.sourceRefs[0].extra = 1),
    (a) => (a.state.extra = 1),
    (a) => (a.state.status = 'bad'),
    (a) => (a.state.observedAt = null),
    (a) => (a.state.observedAt = 'bad'),
    (a) => (a.state.sourceRunId = null),
    (a) => (a.state.evidenceRefs = []),
    (a) => (a.state.error = { code: 'error', message: '错误' }),
    (a) => (a.state.value = true),
    (a) => (a.state.resolvedCount = -1),
    (a) => (a.state.confidence = 1.1),
    (a) => {
      a.state = unverifiedAnchorState();
      a.state.truncated = true;
    },
    (a) => {
      a.state = unverifiedAnchorState();
      a.state.value = 1;
    },
    (a) => {
      a.state = unverifiedAnchorState();
      a.state.evidenceRefs = [source];
    },
    (a) => {
      a.state.status = 'failed';
      a.state.value = null;
      a.state.error = null;
    },
    (a) => {
      a.state.status = 'failed';
      a.state.error = { code: 'fail', message: '错误', extra: 1 };
    },
    (a) => (a.assetRefs = Array(129).fill(a.assetRefs[0])),
    (a) => (a.assetRefs[0].purpose = 'bad'),
    (a) => (a.shared = [{ anchorId: 'other', count: 1 }]),
    (a) => (a.shared = Array(129).fill({ anchorId: 'other', count: 1 })),
    (a) => (a.authors = []),
    (a) => (a.authors = Array(17).fill(agent)),
    (a) => (a.authors[0].extra = 1),
    (a) => (a.authors[0].at = 'bad'),
    (a) => (a.assetRefs[0].ref = { kind: 'resource', resourceRef: { resourceId: 'resource', contentVersion: 'bad' } }),
    (a) =>
      (a.assetRefs[0].ref = {
        kind: 'resource',
        resourceRef: { resourceId: 'resource', contentVersion: 'generation:1', extra: 1 },
      }),
    (a) => (a.assetRefs[0].ref = { kind: 'bad' }),
    (a) => (a.projection = { artifactId: 'missing', version: 1 }),
    (a) => (a.projection = { artifactId: 'projection', version: 'latest' }),
  ];
  for (const [i, mutate] of mutations.entries()) {
    const f = context(),
      a = anchor();
    mutate(a);
    assert.throws(() => f.validate(a), denied(), `mutation ${i}`);
  }
  for (const target of [
    { type: 'rhino.objects', query: {} },
    { type: 'rhino.objects', query: { ids: [], visible: 'yes' } },
    { type: 'rhino.objects', query: { notes: 'unknown' } },
    { type: 'rhino.objects', query: { names: [1] } },
    { type: 'world.aabb', min: [2, 0, 0], max: [1, 1, 1], unit: 'm', match: 'contains' },
    { type: 'world.aabb', min: [0, 0], max: [1, 1, 1], unit: 'm', match: 'contains' },
    { type: 'rhino.openViewport', viewportName: '' },
  ]) {
    const a = anchor(
      target.type === 'world.aabb' ? 'region' : target.type === 'rhino.openViewport' ? 'view' : 'selection',
      target as AnchorTarget,
    );
    a.constraint = null;
    a.state = unverifiedAnchorState();
    assert.throws(() => context().validate(a), denied());
  }
  for (const key of [
    'value',
    'unit',
    'observedAt',
    'sourceRunId',
    'sourceExecutionId',
    'documentVersion',
    'resolvedCount',
    'confidence',
    'error',
  ]) {
    const a = anchor();
    a.state = unverifiedAnchorState();
    (a.state as any)[key] =
      (anchor().state as any)[key] ??
      (key === 'error'
        ? { code: 'fail', message: '错误' }
        : key === 'documentVersion'
          ? {}
          : key === 'resolvedCount' || key === 'confidence'
            ? 1
            : 'value');
    assert.throws(() => context().validate(a), denied(), key);
  }
});

test('parser rejects duplicates including escaped keys, forbidden keys, malformed and nonfinite JSON', () => {
  for (const text of [
    '{"x":1,"x":2}',
    '{"x":1,"\\u0078":2}',
    '{"__proto__":{}}',
    '{"constructor":0}',
    '[1e400]',
    '[NaN]',
    '[Infinity]',
    '[01]',
    '[1,]',
    '{"x":1,}',
    'true false',
    '"\\q"',
    '"\n"',
    '"unterminated',
  ])
    assert.throws(() => parseAnchorJson(text), denied(), text);
});

test('reference rules reject cross-project, unavailable, mismatched versions and nonvisual projections', () => {
  for (const role of ['projection', 'parent', 'source'] as const)
    for (const reason of ['project', 'unavailable', 'version', 'missing'] as const) {
      const f = context(),
        a = anchor(),
        ref = { artifactId: 'ref', version: 1 };
      f.add(
        ref,
        anchor(),
        reason === 'project' ? 'other-project' : 'project',
        role === 'projection' ? 'image/svg+xml' : ANCHOR_MEDIA_TYPE,
      );
      const row = f.rows.get('ref:1')!;
      if (reason === 'unavailable') row.artifact.availability = 'missing';
      if (reason === 'version') row.artifact.version = 2;
      if (reason === 'missing') f.rows.delete('ref:1');
      if (role === 'projection') a.projection = ref;
      else if (role === 'parent') a.parentAnchorRef = ref;
      else a.assetRefs[0]!.ref = { kind: 'artifact', artifactRef: ref };
      assert.throws(() => f.validate(a), denied(), role + reason);
    }
  for (const mediaType of ['text/vnd.mermaid', 'application/json']) {
    const f = context(),
      a = anchor();
    a.projection = { artifactId: 'projection', version: 1 };
    f.add(a.projection, '', 'project', mediaType);
    assert.throws(() => f.validate(a), denied('投影必须'));
  }
  const f = context(),
    a = anchor();
  a.parentAnchorRef = { artifactId: 'parent', version: 1 };
  const parent = anchor();
  parent.anchorId = 'different';
  f.add(a.parentAnchorRef, parent);
  assert.throws(() => f.validate(a), denied('同一锚点'));
  f.add(a.parentAnchorRef, '{}', 'project', 'text/html');
  assert.throws(() => f.validate(a), denied('锚点成果'));
  f.add(a.parentAnchorRef, '{}');
  assert.throws(() => f.validate(a), denied('父链内容'));
});

test('P1 canonical serialization is idempotent and reordered Unicode/null definitions are equal', () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 0, max: targets.length - 1 }),
      fc.array(fc.constantFrom('汉', '🌱', 'é', 'a', ' '), { minLength: 1, maxLength: 30 }),
      (index, title) => {
        const [kind, target] = targets[index]!,
          a = anchor(kind, target);
        a.title = '锚点' + title.join('');
        a.constraint = null;
        a.state = unverifiedAnchorState();
        const f = context(),
          first = canonicalAnchorJson(f.validate(a)),
          second = canonicalAnchorJson(f.validate(first));
        assert.equal(first, second);
        const reverse = (value: any): any =>
          Array.isArray(value)
            ? value.map(reverse)
            : value && typeof value === 'object'
              ? Object.fromEntries(
                  Object.entries(value)
                    .reverse()
                    .map(([k, v]) => [k, reverse(v)]),
                )
              : value;
        assert.equal(canonicalizeDefinition(f.validate(reverse(a))), canonicalizeDefinition(f.validate(a)));
      },
    ),
    { seed: 1401, numRuns: 100 },
  );
});

test('P2 observations are monotonic through resets, projection-only versions, and parallel branches', () => {
  const f = context(),
    parentRef = { artifactId: 'parent', version: 1 },
    parent = anchor();
  f.add(parentRef, parent);
  for (const minutes of [-1, 0, 1]) {
    const a = anchor();
    a.parentAnchorRef = parentRef;
    a.state.observedAt = new Date(Date.parse(at) + minutes * 60000).toISOString();
    if (minutes < 0) assert.throws(() => f.validate(a), denied('观察时间'));
    else assert.equal(f.validate(a).state.observedAt, a.state.observedAt);
  }
  const reset = anchor();
  reset.parentAnchorRef = parentRef;
  reset.state = unverifiedAnchorState();
  reset.authors = [human];
  const resetRef = { artifactId: 'reset', version: 1 };
  f.add(resetRef, reset);
  const stale = anchor();
  stale.parentAnchorRef = resetRef;
  stale.state.observedAt = '2026-10-14T16:39:00.000Z';
  assert.throws(() => f.validate(stale), denied('观察时间'));
  const a = anchor();
  a.parentAnchorRef = parentRef;
  a.projection = { artifactId: 'svg', version: 1 };
  f.add(a.projection, '<svg/>', 'project', 'image/svg+xml');
  assert.deepEqual(f.validate(a).state, parent.state);
  // No head table or CAS: both siblings of the same parent remain valid.
  const b = structuredClone(a);
  b.title = '并行版本';
  assert.equal(f.validate(b).anchorId, a.anchorId);
});

test('P3 twenty seeded definition mutations are rejected after any human ancestor, drafts remain editable', () => {
  const f = context(),
    rootRef = { artifactId: 'root', version: 1 },
    parentRef = { artifactId: 'parent', version: 1 },
    root = anchor(),
    parent = anchor();
  root.authors = [human];
  parent.parentAnchorRef = rootRef;
  f.add(rootRef, root);
  f.add(parentRef, parent);
  const values = fc.sample(fc.integer({ min: 10, max: 100000 }), { seed: 1403, numRuns: 20 });
  for (const [i, value] of values.entries()) {
    const a = anchor();
    a.parentAnchorRef = parentRef;
    if (i % 5 === 0) (a.target as any).jsonPointer = '/metric-' + value;
    else if (i % 5 === 1) a.constraint!.value = value;
    else if (i % 5 === 2) a.constraint!.operator = 'gte';
    else if (i % 5 === 3) a.constraint!.unit = 'unit-' + value;
    else a.constraint!.sourceRefs = [{ ...source, locator: '/' + value }];
    assert.throws(() => f.validate(a), denied('代指与要求只能由人修改'));
  }
  root.authors = [agent];
  f.add(rootRef, root);
  const draft = anchor();
  draft.parentAnchorRef = parentRef;
  draft.constraint!.value = 9;
  assert.equal(f.validate(draft).constraint!.value, 9);
  draft.authors = [human];
  assert.deepEqual(f.validate(draft).authors, [agent], 'model supplied authors cannot confirm a draft');
  const q = anchor('selection', targets[2]![1]);
  q.state = unverifiedAnchorState();
  q.authors = [human];
  f.add(rootRef, q);
  const queryMutation = structuredClone(q);
  queryMutation.parentAnchorRef = rootRef;
  (queryMutation.target as any).query.names = ['别的构件'];
  assert.throws(() => f.validate(queryMutation), denied('代指与要求只能由人修改'));
});

test('parent trust, author authority and chain traversal come from publication records, not JSON claims', () => {
  const f = context(), ref = { artifactId: 'parent', version: 1 }, parent = anchor();
  const child = anchor();
  child.parentAnchorRef = ref;
  child.constraint!.value = 9;
  f.add(ref, parent);
  // A human JSON claim cannot turn an agent publication into a confirmed definition.
  parent.authors = [human];
  f.rows.get('parent:1')!.content = canonicalAnchorJson(parent);
  assert.equal(f.validate(child).constraint!.value, 9);
  // Conversely, stripping human authors in JSON cannot unlock a human publication.
  parent.authors = [agent];
  f.rows.get('parent:1')!.content = canonicalAnchorJson(parent);
  f.publications.get(ref.artifactId)!.authorsKind = ['human'];
  assert.throws(() => f.validate(child), denied('代指与要求'));
  child.constraint = anchor().constraint;
  child.state.observedAt = '2026-10-14T16:39:00.000Z';
  assert.throws(() => f.validate(child), denied('观察时间'));
  child.state = anchor().state;
  f.publications.delete(ref.artifactId);
  assert.throws(() => f.validate(child), denied('受信发布'));
  f.add(ref, parent);
  f.publications.get(ref.artifactId)!.version = 2;
  assert.throws(() => f.validate(child), denied('受信发布'));
  f.publications.get(ref.artifactId)!.version = 1;
  f.publications.get(ref.artifactId)!.parentAnchorRef = { artifactId: 'forged-ancestor', version: 1 };
  assert.throws(() => f.validate(child), denied('发布记录不一致'));
  f.publications.get(ref.artifactId)!.parentAnchorRef = null;
  const descendantRef = { artifactId: 'descendant', version: 1 }, descendant = anchor();
  descendant.parentAnchorRef = ref;
  f.add(descendantRef, descendant);
  child.parentAnchorRef = descendantRef;
  f.publications.delete(ref.artifactId);
  assert.throws(() => f.validate(child), denied('受信发布'), 'every ancestor must be trusted');
});

test('observed null values are accepted only without a constraint across all target kinds', () => {
  for (const [kind, target] of targets) {
    const a = anchor(kind, target);
    a.state.value = null;
    assert.throws(() => context().validate(a), denied('观察值不能为空'));
    a.constraint = null;
    assert.equal(context().validate(a).state.value, null);
  }
  for (const value of [2.5, true, '满足'] as const) {
    const a = anchor();
    a.target = { type: 'artifact.scalar', artifactRef: evidence, jsonPointer: '/value', valueType: typeof value as 'number' | 'boolean' | 'string', unit: null };
    a.constraint = { operator: 'eq', value, unit: null, sourceRefs: [source] };
    a.state.value = value;
    assert.equal(context().validate(a).state.value, value);
    a.state.value = null;
    assert.throws(() => context().validate(a), denied('观察值不能为空'));
  }
});

test('human definition changes always reset observations, including supplied evidence; confirmation retains state', () => {
  const f = context(human),
    parentRef = { artifactId: 'parent', version: 1 };
  f.add(parentRef, anchor());
  const a = anchor();
  a.parentAnchorRef = parentRef;
  a.constraint!.value = 2.4;
  a.state = {
    ...unverifiedAnchorState(),
    status: 'failed',
    observedAt: at,
    error: { code: 'failed', message: '失败' },
  };
  assert.deepEqual(f.validate(a).state, unverifiedAnchorState());
  assert.deepEqual(f.validate(a).authors, [human]);
  a.state.observedAt = '2026-10-14T16:39:00.000Z';
  assert.deepEqual(
    f.validate(a).state,
    unverifiedAnchorState(),
    'discarded failed observation does not prevent human reset',
  );
  a.state = anchor().state;
  assert.deepEqual(f.validate(a).state, unverifiedAnchorState());
  assert.deepEqual(f.validate(a).shared, []);
  a.state.observedAt = '2026-10-14T16:39:00.000Z';
  assert.deepEqual(f.validate(a).state, unverifiedAnchorState(), 'old observed evidence cannot survive a definition change');
  a.constraint = anchor().constraint;
  a.state = anchor().state;
  assert.deepEqual(f.validate(a).state, a.state, 'confirmation without a definition change preserves the observation');
  (a.target as Extract<AnchorTarget, { type: 'artifact.scalar' }>).jsonPointer = '/new-value';
  assert.deepEqual(f.validate(a).state, unverifiedAnchorState(), 'target changes also invalidate observations');
});

test('a person refreshing only a cited resource version keeps the observation; other source changes still reset', () => {
  const f = context(human),
    parentRef = { artifactId: 'parent', version: 1 };
  f.ctx.resourceExists = (id, version) => (id === 'resource' || id === 'other') && ['generation:1', 'generation:2'].includes(version);
  const cite = (resourceId: string, contentVersion: string) => ({ kind: 'resource' as const, resourceRef: { resourceId, contentVersion }, locator: '/req' });
  const base = anchor();
  base.constraint!.sourceRefs = [cite('resource', 'generation:1')];
  f.add(parentRef, base);
  const next = () => {
    const a = structuredClone(base);
    a.parentAnchorRef = parentRef;
    return a;
  };
  const refreshed = next();
  refreshed.constraint!.sourceRefs = [cite('resource', 'generation:2')];
  refreshed.state.evidenceRefs = [cite('resource', 'generation:2')];
  assert.deepEqual(f.validate(refreshed).state, refreshed.state, 'still holds: a contentVersion-only refresh is evidence, not a new requirement');
  const otherResource = next();
  otherResource.constraint!.sourceRefs = [cite('other', 'generation:2')];
  assert.deepEqual(f.validate(otherResource).state, unverifiedAnchorState(), 'citing a different resource is a definition change');
  const otherLocator = next();
  otherLocator.constraint!.sourceRefs = [{ ...cite('resource', 'generation:2'), locator: '/elsewhere' }];
  assert.deepEqual(f.validate(otherLocator).state, unverifiedAnchorState(), 'a different locator is a definition change');
  const otherValue = next();
  otherValue.constraint!.sourceRefs = [cite('resource', 'generation:2')];
  otherValue.constraint!.value = 2.4;
  assert.deepEqual(f.validate(otherValue).state, unverifiedAnchorState(), 'the condition still resets');
  // Agents gain nothing: their definition check stays exact.
  const g = context(agent);
  g.ctx.resourceExists = f.ctx.resourceExists;
  g.add(parentRef, { ...base, authors: [human] });
  assert.throws(() => g.validate(refreshed), denied('代指与要求只能由人修改'));
});

test('P4 parser character, UTF-8 byte, depth, node and string boundaries reject without truncation', () => {
  for (const delta of [-1, 0, 1]) {
    const chars = '0' + ' '.repeat(ANCHOR_LIMITS.chars + delta - 1);
    if (delta <= 0) assert.equal(parseAnchorJson(chars), 0);
    else assert.throws(() => parseAnchorJson(chars), denied('字符或字节'));
    // 256 bounded strings keep total characters below the independent character limit.
    const pieces = Array(256).fill('汉'.repeat(1360));
    let bytes = JSON.stringify(pieces);
    const pad = ANCHOR_LIMITS.bytes + delta - Buffer.byteLength(bytes);
    bytes += ' '.repeat(pad);
    if (delta <= 0) assert.equal((parseAnchorJson(bytes) as unknown[]).length, 256);
    else assert.throws(() => parseAnchorJson(bytes), denied('字符或字节'));
    const depth = ANCHOR_LIMITS.depth + delta,
      nested = '['.repeat(depth) + '0' + ']'.repeat(depth);
    if (delta <= 0) parseAnchorJson(nested);
    else assert.throws(() => parseAnchorJson(nested), denied('深度'));
    const nodes =
      '[' +
      Array(ANCHOR_LIMITS.nodes + delta - 1)
        .fill('0')
        .join(',') +
      ']';
    if (delta <= 0) parseAnchorJson(nodes);
    else assert.throws(() => parseAnchorJson(nodes), denied('节点'));
    const string = JSON.stringify('a'.repeat(ANCHOR_LIMITS.string + delta));
    if (delta <= 0) parseAnchorJson(string);
    else assert.throws(() => parseAnchorJson(string), denied('字符串'));
  }
});

test('P4 schema arrays and parent chain boundaries are enforced', () => {
  for (const delta of [-1, 0, 1]) {
    const a = anchor(),
      f = context();
    a.title = 'a'.repeat(160 + delta);
    if (delta <= 0) f.validate(a);
    else assert.throws(() => f.validate(a), denied());
    a.title = '锚点';
    a.assetRefs = Array(128 + delta).fill(a.assetRefs[0]);
    if (delta <= 0) f.validate(a);
    else assert.throws(() => f.validate(a), denied());
    a.assetRefs = [];
    a.constraint!.sourceRefs = Array(16 + delta).fill(source);
    if (delta <= 0) f.validate(a);
    else assert.throws(() => f.validate(a), denied());
    a.constraint!.sourceRefs = [source];
    a.state.evidenceRefs = Array(16 + delta).fill(source);
    if (delta <= 0) f.validate(a);
    else assert.throws(() => f.validate(a), denied());
    a.state.evidenceRefs = [source];
    a.authors = Array(16 + delta).fill(agent);
    if (delta <= 0) f.validate(a);
    else assert.throws(() => f.validate(a), denied());
    const c = context();
    let ref: ArtifactRef | null = null;
    for (let i = 0; i < 256 + delta; i++) {
      const parent = anchor();
      parent.parentAnchorRef = ref;
      ref = { artifactId: 'chain-' + i, version: 1 };
      c.add(ref, parent);
    }
    const child = anchor();
    child.parentAnchorRef = ref;
    if (delta <= 0) c.validate(child);
    else assert.throws(() => c.validate(child), denied('256'));
  }
  const f = context(),
    a = anchor(),
    ref = { artifactId: 'cycle', version: 1 };
  a.parentAnchorRef = ref;
  f.add(ref, a);
  assert.throws(() => f.validate(a), denied('父链状态未知'));
});

function artifactsFixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-anchor-')),
    store = new Store(directory, true);
  const auth = new Auth(store, [
    {
      principalId: 'owner',
      accountName: 'owner',
      displayName: 'Owner',
      projectIds: ['project'],
      google: { subject: 'owner' },
    },
  ]);
  const artifacts = new Artifacts(store, auth, 'http://localhost', () => {});
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { store, artifacts };
}
test('managed anchor bytes are canonical, author stamped, classified and linked to parent; rejection creates nothing', (t) => {
  const { artifacts, store } = artifactsFixture(t);
  const a = anchor('view', targets[4]![1]);
  a.constraint = null;
  a.state = unverifiedAnchorState();
  a.assetRefs = [];
  a.authors = [human];
  const ref = artifacts.createVisual(
      'project',
      'run',
      '视图',
      'anchor',
      JSON.stringify(a),
      agent as Extract<AnchorAuthor, { kind: 'agent' }>,
    ),
    meta = artifacts.get(ref);
  assert.deepEqual(
    [meta.kind, meta.mediaType, meta.name, meta.sourceRunId],
    ['json', ANCHOR_MEDIA_TYPE, '视图.anchor.json', 'run'],
  );
  const bytes = readFileSync(artifacts.path(ref), 'utf8'),
    saved = JSON.parse(bytes);
  assert.deepEqual(saved.authors, [agent]);
  assert.equal(bytes, canonicalAnchorJson(saved));
  assert.deepEqual(store.get('anchor_publication', anchorPublicationKey('project', ref.artifactId)), {
    version: 1, anchorId: a.anchorId, authorsKind: ['agent'], parentAnchorRef: null, publishedAt: meta.createdAt, channel: 'agent',
  });
  a.parentAnchorRef = ref;
  const confirmedRef = artifacts.createAnchor('project', '', JSON.stringify(a), human, ref);
  assert.deepEqual(artifacts.get(confirmedRef).parentRefs, [ref]);
  assert.equal(artifacts.get(confirmedRef).sourceRunId, undefined);
  assert.deepEqual(store.get('anchor_publication', anchorPublicationKey('project', confirmedRef.artifactId)), {
    version: 1, anchorId: a.anchorId, authorsKind: ['human'], parentAnchorRef: ref, publishedAt: artifacts.get(confirmedRef).createdAt, channel: 'human',
  });
  a.parentAnchorRef = confirmedRef;
  (a.target as any).viewportName = '顶视';
  const before = store.all('artifact').length;
  const publicationsBefore = store.all('anchor_publication').length;
  assert.throws(
    () => artifacts.createVisual('project', 'run', '视图', 'anchor', JSON.stringify(a), agent as any),
    denied('代指与要求'),
  );
  assert.equal(store.all('artifact').length, before);
  assert.equal(store.all('anchor_publication').length, publicationsBefore);
  assert.throws(
    () => artifacts.createAnchor('project', '', JSON.stringify(a), human, null),
    (error) => error instanceof CloudError && error.error.code === 'anchor_parent_mismatch',
  );
  assert.equal(store.all('artifact').length, before);
  assert.equal(store.all('anchor_publication').length, publicationsBefore);
});

test('trusted publications survive reopening and protect definitions and observation time through human resets', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-anchor-provenance-'));
  let store = new Store(directory, true);
  const accounts = [{ principalId: 'owner', accountName: 'owner', displayName: 'Owner', google: { subject: 'owner' } }];
  let artifacts = new Artifacts(store, new Auth(store, accounts), 'http://localhost', () => {});
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const evidenceRef = artifacts.createManaged('project', 'run', 'evidence.json', '{}', 'json', 'application/json');
  const a = anchor('view', targets[4]![1]);
  a.assetRefs = [];
  a.constraint!.sourceRefs = [{ kind: 'artifact', artifactRef: evidenceRef }];
  a.state.evidenceRefs = [{ kind: 'artifact', artifactRef: evidenceRef }];
  const rootRef = artifacts.createAnchor('project', '', JSON.stringify(a), human);
  const record = store.get<AnchorPublicationRecord>('anchor_publication', anchorPublicationKey('project', rootRef.artifactId));
  store.close();
  store = new Store(directory);
  artifacts = new Artifacts(store, new Auth(store, accounts), 'http://localhost', () => {});
  assert.deepEqual(store.get('anchor_publication', anchorPublicationKey('project', rootRef.artifactId)), record);
  assert.equal(store.get('anchor_publication', anchorPublicationKey('other-project', rootRef.artifactId)), undefined);
  a.parentAnchorRef = rootRef;
  a.authors = [agent];
  const unchangedRef = artifacts.createVisual('project', 'run', '', 'anchor', JSON.stringify(a), agent as Extract<AnchorAuthor, { kind: 'agent' }>);
  a.parentAnchorRef = unchangedRef;
  a.constraint!.value = 2.4;
  assert.throws(() => artifacts.createVisual('project', 'run', '', 'anchor', JSON.stringify(a), agent as any), denied('代指与要求'));
  const resetRef = artifacts.createAnchor('project', '', JSON.stringify(a), human, unchangedRef);
  const reset = JSON.parse(readFileSync(artifacts.path(resetRef), 'utf8')) as AnchorV1;
  assert.deepEqual(reset.state, unverifiedAnchorState());
  assert.deepEqual(reset.shared, []);
  a.parentAnchorRef = resetRef;
  a.state.observedAt = '2026-10-14T16:39:00.000Z';
  assert.throws(() => artifacts.createVisual('project', 'run', '', 'anchor', JSON.stringify(a), agent as any), denied('观察时间'));
  a.state.observedAt = '2026-10-14T16:41:00.000Z';
  assert.ok(artifacts.createVisual('project', 'run', '', 'anchor', JSON.stringify(a), agent as any).artifactId);
});

test('publication write failure rolls back artifact metadata and all trust records', (t) => {
  const { artifacts, store } = artifactsFixture(t);
  const a = anchor('view', targets[4]![1]);
  a.constraint = null;
  a.state = unverifiedAnchorState();
  a.assetRefs = [];
  const put = store.put.bind(store);
  t.mock.method(store, 'put', (bucket: string, key: string, value: unknown) => {
    if (bucket === 'anchor_publication') throw new Error('publication write failure');
    put(bucket, key, value);
  });
  assert.throws(() => artifacts.createAnchor('project', '', JSON.stringify(a), human), /publication write failure/);
  assert.equal(store.all('artifact').length, 0);
  assert.equal(store.all('anchor_publication').length, 0);
});

test('human HTTP entry uses session/member/CSRF checks, stamps principal and rejects envelope mismatch', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-anchor-http-'));
  const service = new AiMoSessionService({
    dataDirectory: directory,
    initialize: true,
    publicUrl: 'http://127.0.0.1:3000',
    accounts: ['owner', 'outsider'].map((name) => ({
      principalId: name,
      accountName: name,
      displayName: name,
      google: { subject: name },
    })),
    piFactory: {
      history: () => [],
      open: async () => {
        throw new Error('no model');
      },
    },
  });
  const http = new CloudHttp(service, { publicUrl: 'http://127.0.0.1:3000' });
  t.after(async () => {
    await http.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const login = service.auth.createSession('owner'),
    cookie = 'aimo_session=' + login.sessionId,
    actor = service.auth.authenticate(cookie, undefined),
    project = service.createProject(actor, '锚点');
  await http.listen(0);
  const address = http.server.address();
  assert.ok(address && typeof address !== 'string');
  const url = `http://127.0.0.1:${address.port}/api/v1/projects/${project.projectId}/anchors`;
  const post = (body: unknown, extra: Record<string, string> = {}) =>
    fetch(url, {
      method: 'POST',
      headers: {
        Cookie: cookie,
        Origin: 'http://127.0.0.1:3000',
        'X-CSRF-Token': login.session.csrfToken,
        'Content-Type': 'application/json',
        ...extra,
      },
      body: JSON.stringify(body),
    });
  const a = anchor('view', targets[4]![1]);
  a.constraint = null;
  a.state = unverifiedAnchorState();
  a.assetRefs = [];
  const created = await post({ content: JSON.stringify(a) });
  assert.equal(created.status, 200);
  const result = (await created.json()) as ArtifactRef;
  assert.deepEqual(Object.keys(result).sort(), ['artifactId', 'version']);
  const saved = JSON.parse(readFileSync(service.artifacts.path(result), 'utf8'));
  assert.equal(saved.authors[0].kind, 'human');
  assert.equal(saved.authors[0].principalId, 'owner');
  assert.equal((await post({ parentAnchorRef: null, content: JSON.stringify(a), extra: true })).status, 400);
  assert.equal((await post({ parentAnchorRef: result, content: JSON.stringify(a) })).status, 400);
  const explicitRoot = await post({ parentAnchorRef: null, content: JSON.stringify(a) });
  assert.equal(explicitRoot.status, 200);
  for (const body of [null, [], {}, { content: '' }, { content: 1 }, { content: JSON.stringify(a), parentAnchorRef: {} }, { content: JSON.stringify(a), parentAnchorRef: { ...result, version: 0 } }, { content: JSON.stringify(a), parentAnchorRef: { ...result, extra: true } }]) {
    assert.equal((await post(body)).status, 400, JSON.stringify(body));
  }
  assert.equal(
    (await post({ parentAnchorRef: null, content: JSON.stringify(a) }, { 'X-CSRF-Token': 'bad' })).status,
    403,
  );
  const outsider = service.auth.createSession('outsider');
  assert.equal(
    (
      await post(
        { parentAnchorRef: null, content: JSON.stringify(a) },
        { Cookie: 'aimo_session=' + outsider.sessionId, 'X-CSRF-Token': outsider.session.csrfToken },
      )
    ).status,
    403,
  );
  a.parentAnchorRef = result;
  (a.target as any).viewportName = '顶视';
  assert.equal((await post({ content: JSON.stringify(a) })).status, 400, 'omitted envelope parent means root, never bypasses a content parent');
  const changed = await post({ parentAnchorRef: result, content: JSON.stringify(a) });
  assert.equal(changed.status, 200);
});

test(
  'real Pi visual tool exposes anchor, preserves core guidance and carries server run/call authors to delivery',
  { timeout: 30000 },
  async (t) => {
    const { ModelRuntime } = await import('@earendil-works/pi-coding-agent');
    const { createAssistantMessageEventStream } = await import('@earendil-works/pi-ai');
    const { getCurrentTools, getCurrentSystemPrompt } = await import('@earendil-works/pi-ai/utils/transcript');
    const directory = mkdtempSync(join(tmpdir(), 'aimo-anchor-pi-'));
    const provider = 'anchor-test',
      model = 'scripted',
      zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    const a = anchor('view', targets[4]![1]);
    a.constraint = null;
    a.state = unverifiedAnchorState();
    a.assetRefs = [];
    a.authors = [human];
    let service: AiMoSessionService,
      projectId = '',
      turn = 0;
    const create = ModelRuntime.create.bind(ModelRuntime);
    t.mock.method(ModelRuntime, 'create', async (options: Parameters<typeof ModelRuntime.create>[0]) => {
      const runtime = await create(options);
      runtime.registerProvider(provider, {
        api: 'openai-completions',
        baseUrl: 'http://127.0.0.1:1',
        apiKey: 'test-only',
        models: [
          {
            id: model,
            name: 'Anchor test',
            reasoning: false,
            input: ['text'],
            cost: zeroCost,
            contextWindow: 32768,
            maxTokens: 1024,
          },
        ],
        streamSimple: (_model, context) => {
          const visual = getCurrentTools(context.messages)?.find((tool) => tool.name === 'aimo_create_visual');
          assert.ok((visual?.parameters as any)?.properties?.format?.enum?.includes('anchor'));
          assert.ok(
            getCurrentSystemPrompt(context.messages)?.includes(
              "Whenever making a measurable judgment about a design (metrics, quantities, or whether requirements are met), deliver it with aimo_create_visual(format='anchor') and cite evidence;",
            ),
          );
          const content: import('@earendil-works/pi-ai').AssistantMessage['content'] =
            ++turn === 1
              ? [
                  {
                    type: 'toolCall',
                    id: 'anchor-call',
                    name: 'aimo_create_visual',
                    arguments: { name: '视图锚点', format: 'anchor', content: JSON.stringify(a) },
                  },
                ]
              : turn === 2
                ? [
                    {
                      type: 'toolCall',
                      id: 'complete-call',
                      name: 'aimo_complete',
                      arguments: {
                        summary: '锚点已生成',
                        artifactRefs: service.artifacts
                          .list(projectId)
                          .filter((row) => row.mediaType === ANCHOR_MEDIA_TYPE)
                          .map((row) => ({ artifactId: row.artifactId, version: row.version })),
                      },
                    },
                  ]
                : [{ type: 'text', text: '锚点已交付' }];
          assert.ok(turn <= 3, 'unexpected extra model round');
          const stopReason = turn <= 2 ? 'toolUse' : 'stop';
          const message: import('@earendil-works/pi-ai').AssistantMessage = {
            role: 'assistant',
            content,
            api: 'openai-completions',
            provider,
            model,
            stopReason,
            timestamp: Date.now(),
            usage: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 0,
              cost: { ...zeroCost, total: 0 },
            },
          };
          const stream = createAssistantMessageEventStream();
          stream.push({ type: 'start', partial: message });
          stream.push({ type: 'done', reason: stopReason, message });
          return stream;
        },
      });
      return runtime;
    });
    service = new AiMoSessionService({
      dataDirectory: directory,
      initialize: true,
      publicUrl: 'http://127.0.0.1:3000',
      accounts: [{ principalId: 'owner', accountName: 'owner', displayName: 'Owner', google: { subject: 'owner' } }],
      pi: { provider, model, apiKey: 'test-only' },
    });
    t.after(async () => {
      await service.close();
      rmSync(directory, { recursive: true, force: true });
    });
    const login = service.auth.createSession('owner'),
      actor = service.auth.authenticate('aimo_session=' + login.sessionId, undefined),
      project = service.createProject(actor, '锚点工具');
    projectId = project.projectId;
    const conversation = service.createConversation(actor, projectId, { title: '工具交付' });
    const receipt = service.submit(actor, conversation.conversationId, {
      clientRequestId: 'anchor-run',
      intent: '交付视图锚点',
      boardId: project.defaultBoardId,
      expectedBoardRevision: 0,
      inputArtifactRefs: [],
      selectionRefs: [],
      annotations: [],
    });
    const deadline = Date.now() + 10000;
    while (service.getRun(actor, receipt.runId).run.phase !== 'terminal') {
      assert.ok(Date.now() < deadline, 'anchor run did not finish');
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const run = service.getRun(actor, receipt.runId).run;
    assert.equal(run.outcome, 'succeeded');
    assert.equal(run.deliverableRefs?.length, 1);
    const ref = run.deliverableRefs![0]!,
      saved = JSON.parse(readFileSync(service.artifacts.path(ref), 'utf8'));
    assert.deepEqual(
      saved.authors.map((author: AnchorAuthor) => author.kind),
      ['agent'],
    );
    assert.equal(saved.authors[0].runId, receipt.runId);
    assert.equal(saved.authors[0].toolCallId, 'anchor-call');
  },
);

test('managed resource references accept an archived readable artifact version and refuse wrong-project or unknown versions', (t) => {
  const { artifacts, store } = artifactsFixture(t);
  const archived = artifacts.createManaged('project', 'run', 'input.json', '{}', 'json', 'application/json');
  store.put('artifact', archived.artifactId + ':2', { ...artifacts.get(archived), version: 2 });
  store.put('design_resource', 'resource', {
    resourceId: 'resource',
    projectId: 'project',
    kind: 'file',
    title: '输入',
    revision: 0,
    artifactRef: archived,
    createdAt: at,
    updatedAt: at,
  });
  const a = anchor('view', targets[4]![1]);
  a.constraint = null;
  a.state = unverifiedAnchorState();
  a.assetRefs = [
    {
      purpose: 'input',
      ref: {
        kind: 'resource',
        resourceRef: { resourceId: 'resource', contentVersion: `artifact:${archived.artifactId}@1` },
      },
    },
  ];
  assert.ok(artifacts.createAnchor('project', '', JSON.stringify(a), human).artifactId);
  (
    a.assetRefs[0]!.ref as Extract<
      typeof source | { kind: 'resource'; resourceRef: { resourceId: string; contentVersion: string } },
      { kind: 'resource' }
    >
  ).resourceRef.contentVersion = `artifact:${archived.artifactId}@9`;
  assert.throws(() => artifacts.createAnchor('project', '', JSON.stringify(a), human), denied('引用资源'));
  (a.assetRefs[0]!.ref as any).resourceRef.contentVersion = `artifact:${archived.artifactId}@1`;
  store.put('design_resource', 'resource', {
    resourceId: 'resource',
    projectId: 'other-project',
    kind: 'file',
    title: '其他项目',
    revision: 0,
    artifactRef: archived,
    createdAt: at,
    updatedAt: at,
  });
  assert.throws(() => artifacts.createAnchor('project', '', JSON.stringify(a), human), denied('引用资源'));
});

test('intent targets copy bounded page boxes and text excerpts; hints do not alter identity', async () => {
  const { constraintTargetKey } = await import('../src/anchor-entities.js');
  const region = { type: 'artifact.region' as const, artifactRef: evidence, pageId: 'page-1', box: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 }, annotationId: 'mark-1' };
  const text = { type: 'artifact.text' as const, artifactRef: evidence, excerpt: '竖向节奏', start: 3, end: 7 };
  for (const target of [region, text, { type: 'artifact.whole' as const, artifactRef: evidence }]) {
    const a = anchor('intent', target); a.constraint = { text: '保持竖向节奏', sourceRefs: [source] }; a.state = unverifiedAnchorState();
    assert.equal(context().validate(a).kind, 'intent');
    assert.throws(() => context().validate({ ...a, scope: 'turn' } as any), denied());
    assert.throws(() => context().validate({ ...a, target: { ...target, extra: true } } as any), denied());
    assert.throws(() => context().validate({ ...a, constraint: { ...a.constraint, operator: 'eq' } } as any), denied());
    assert.throws(() => context().validate({ ...a, constraint: { text: 'x'.repeat(121), sourceRefs: [source] } }), denied());
    assert.throws(() => context().validate({ ...a, constraint: null }), denied());
    const wrong = context(); wrong.rows.get('evidence:1')!.artifact.projectId = 'foreign'; assert.throws(() => wrong.validate(a), denied());
    const missing = context(); missing.rows.clear(); assert.throws(() => missing.validate(a), denied());
  }
  assert.equal(constraintTargetKey('intent', region, '节奏'), constraintTargetKey('intent', { ...region, annotationId: 'deleted-mark' }, '节奏'));
  assert.equal(constraintTargetKey('intent', text, '节奏'), constraintTargetKey('intent', { ...text, start: 30, end: 34 }, '节奏'));
  assert.notEqual(constraintTargetKey('intent', region, '节奏'), constraintTargetKey('intent', region, '材料'));
  for (const target of [{ ...region, pageId: '' }, { ...region, box: { ...region.box, w: 0 } }, { ...region, box: { ...region.box, x: 0.9 } }, { ...text, excerpt: 'x'.repeat(281) }, { ...text, end: undefined }, { ...text, start: 8, end: 7 }]) {
    const a = anchor('intent', target as any); a.constraint = { text: '节奏', sourceRefs: [source] }; a.state = unverifiedAnchorState();
    assert.throws(() => context().validate(a), denied());
  }
});

test('intent observations require boolean judgment, confidence, null unit and result evidence; human text stays protected', () => {
  const a = anchor('intent', { type: 'artifact.whole', artifactRef: evidence });
  a.constraint = { text: '保持竖向节奏', sourceRefs: [source] };
  a.state = { ...a.state, value: true, unit: null, confidence: 0.9 };
  assert.equal(context().validate(a).state.value, true);
  assert.throws(() => context(human).validate(a), denied('只能由'));
  assert.throws(() => context({ ...agent, runId: 'other-run' } as AnchorAuthor).validate(a), denied('只能由'));
  assert.equal(context().validate({ ...a, state: { ...a.state, value: false } }).state.value, false);
  for (const change of [{ value: 1 }, { unit: 'm' }, { confidence: null }, { evidenceRefs: [] }, { evidenceRefs: [{ kind: 'resource', resourceRef: { resourceId: 'resource', contentVersion: 'generation:1' } }] }])
    assert.throws(() => context().validate({ ...a, state: { ...a.state, ...change } } as AnchorV1), denied());
  const f = context(), parent = { artifactId: 'intent-parent', version: 1 };
  f.add(parent, { ...a, authors: [human] });
  const next = { ...a, parentAnchorRef: parent, constraint: { text: '换成水平节奏', sourceRefs: [source] } };
  assert.throws(() => f.validate(next), denied('代指与要求'));
  f.ctx.author = human;
  assert.deepEqual(f.validate(next).state, unverifiedAnchorState());
});
