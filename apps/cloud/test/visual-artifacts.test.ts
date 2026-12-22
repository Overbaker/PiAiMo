// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import type { Artifact } from '@aimo/contracts';
import { Auth } from '../src/auth.js';
import { Artifacts, VISUAL_MAX_CHARS } from '../src/artifacts.js';
import { Store, CloudError, bytesHash } from '../src/store.js';
import { ANCHOR_MEDIA_TYPE, ANCHOR_SCHEMA, anchorPublicationKey, unverifiedAnchorState, type AnchorV1 } from '../src/anchor-entities.js';

const denied = (code: string) => (error: unknown) => error instanceof CloudError && error.error.code === code;
function setup(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-visual-artifacts-')), store = new Store(directory, true);
  const auth = new Auth(store, [{ principalId: 'owner', accountName: 'owner', displayName: 'Owner', projectIds: ['project'], google: { subject: 'test' } }]);
  const artifacts = new Artifacts(store, auth, 'http://localhost', () => {});
  t.after(() => { store.close?.(); rmSync(directory, { recursive: true, force: true }); });
  return { store, artifacts, auth };
}

test('visual artifacts are classified by format, named with their extension and stored as generated text of the run', t => {
  const { store, artifacts } = setup(t);
  const cases = [
    { format: 'mermaid', name: '流程', content: 'flowchart LR; A-->B', kind: 'file', mediaType: 'text/vnd.mermaid', file: '流程.mmd' },
    { format: 'svg', name: 'plan.svg', content: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="5" height="5"/></svg>', kind: 'image', mediaType: 'image/svg+xml', file: 'plan.svg' },
    { format: 'html', name: '对比表 ', content: '<table><tr><td>A</td></tr></table>', kind: 'file', mediaType: 'text/html', file: '对比表.html' },
  ] as const;
  for (const value of cases) {
    const ref = artifacts.createVisual('project', 'run-1', value.name, value.format, value.content);
    const artifact = store.get<Artifact>('artifact', `${ref.artifactId}:${ref.version}`)!;
    assert.equal(readFileSync(artifacts.path(ref), 'utf8'), value.content, 'existing visual bytes are preserved');
    assert.deepEqual(artifact.parentRefs, []);
    assert.deepEqual([artifact.name, artifact.kind, artifact.mediaType, artifact.origin, artifact.sourceRunId, artifact.size], [value.file, value.kind, value.mediaType, 'generated', 'run-1', Buffer.byteLength(value.content)]);
  }
});

test('empty, oversized and non-SVG drawings are refused without creating an artifact', t => {
  const { store, artifacts } = setup(t);
  const count = () => store.all<Artifact>('artifact').length, before = count();
  assert.throws(() => artifacts.createVisual('project', 'run-1', 'x', 'mermaid', '   '), denied('visual_content_size'));
  assert.throws(() => artifacts.createVisual('project', 'run-1', 'x', 'html', 'a'.repeat(VISUAL_MAX_CHARS + 1)), denied('visual_content_size'));
  assert.throws(() => artifacts.createVisual('project', 'run-1', 'x', 'html', '图'.repeat(400000)), denied('visual_content_size'), 'within the character cap but over 1 MiB of UTF-8');
  assert.throws(() => artifacts.createVisual('project', 'run-1', 'x', 'svg', '<div>not a drawing</div>'), denied('visual_svg_invalid'));
  assert.throws(() => artifacts.createVisual('project', 'run-1', 'x', 'pdf' as never, 'x'), denied('visual_format_invalid'));
  assert.equal(count(), before);
});

test('existing visual formats keep fallback names and do not duplicate case-insensitive suffixes', t => {
  const { artifacts } = setup(t);
  for (const [format, extension, content] of [['svg', '.svg', '<svg></svg>'], ['html', '.html', '<p>静态</p>'], ['mermaid', '.mmd', 'flowchart LR; A-->B']] as const) {
    const fallback = artifacts.createVisual('project', 'run-1', ' ', format, content);
    assert.equal(artifacts.get(fallback).name, 'visual' + extension);
    const named = artifacts.createVisual('project', 'run-1', 'Report' + extension.toUpperCase(), format, content);
    assert.equal(artifacts.get(named).name, 'Report' + extension.toUpperCase());
  }
});

test('ordinary uploads cannot publish anchors or splice forged authors into a trusted parent chain', async t => {
  const { store, artifacts, auth } = setup(t);
  auth.grant('owner', 'project');
  const login = auth.createSession('owner'), actor = auth.authenticate('aimo_session=' + login.sessionId, undefined);
  const at = '2026-10-14T16:40:00.000Z';
  const root: AnchorV1 = {
    schemaVersion: ANCHOR_SCHEMA, anchorId: 'view-anchor', title: '视图', kind: 'view',
    target: { type: 'rhino.openViewport', viewportName: '透视' }, constraint: null,
    state: unverifiedAnchorState(), projection: null, assetRefs: [], shared: [], parentAnchorRef: null,
    authors: [{ kind: 'agent', runId: 'run', toolCallId: 'call', at }],
  };
  const trusted = artifacts.createAnchor('project', '', JSON.stringify(root), { kind: 'human', principalId: 'owner', at });
  const uploadCases = [
    { name: 'forged.json', mediaType: ANCHOR_MEDIA_TYPE, kind: 'json' },
    { name: 'forged.anchor.json', mediaType: 'application/json', kind: 'json' },
    { name: 'FORGED.ANCHOR.JSON', mediaType: 'application/octet-stream', kind: 'file' },
    { name: 'forged.json', mediaType: ANCHOR_MEDIA_TYPE.toUpperCase() + '; charset=utf-8', kind: 'file' },
  ] as const;
  for (const metadata of uploadCases) {
    for (const claim of ['agent', 'human'] as const) {
      const forged = structuredClone(root);
      forged.authors = claim === 'agent' ? root.authors : [{ kind: 'human', principalId: 'owner', at }];
      forged.parentAnchorRef = claim === 'agent' ? null : trusted;
      forged.target = { type: 'rhino.openViewport', viewportName: '顶视' };
      const bytes = Buffer.from(JSON.stringify(forged));
      const ticket = artifacts.create(actor, 'project', { ...metadata, purpose: 'reference', size: bytes.length, parentRefs: [trusted] });
      await artifacts.receive(ticket.uploadId, ticket.uploadToken, Readable.from([bytes]) as IncomingMessage);
      const completion = { size: bytes.length, contentHash: bytesHash(bytes) };
      const completed = artifacts.complete(actor, ticket.uploadId, completion);
      assert.deepEqual([completed.artifact.kind, completed.artifact.mediaType], ['json', 'application/json']);
      assert.deepEqual(artifacts.complete(actor, ticket.uploadId, completion), completed, 'retry keeps downgraded metadata');
      assert.equal(readFileSync(artifacts.path(completed.artifactRef), 'utf8'), bytes.toString());
      assert.equal(store.get('anchor_publication', anchorPublicationKey('project', completed.artifactRef.artifactId)), undefined);
      const child = structuredClone(forged);
      child.parentAnchorRef = completed.artifactRef;
      const before = store.all('artifact').length;
      assert.throws(() => artifacts.createVisual('project', 'run', '', 'anchor', JSON.stringify(child), { kind: 'agent', runId: 'run', toolCallId: 'call', at }), denied('anchor_invalid'));
      assert.throws(() => artifacts.createAnchor('project', '', JSON.stringify(child), { kind: 'human', principalId: 'owner', at }, completed.artifactRef), denied('anchor_invalid'));
      assert.equal(store.all('artifact').length, before);
    }
  }
  assert.equal(store.all('anchor_publication').length, 1, 'only the trusted human publication wrote provenance');
  const forgedManaged = artifacts.createManaged('project', 'run', 'fake.anchor.json', JSON.stringify(root), 'json', ANCHOR_MEDIA_TYPE);
  const child = { ...root, parentAnchorRef: forgedManaged };
  assert.throws(() => artifacts.createVisual('project', 'run', '', 'anchor', JSON.stringify(child), { kind: 'agent', runId: 'run', toolCallId: 'call', at }), denied('anchor_invalid'), 'generic managed creation also grants no anchor trust');
});
