// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Artifact } from '@aimo/contracts';
import { AiMoSessionService } from '../src/sessions.js';
import { backfillProjectPreviews, withProjectPreview } from '../src/project-preview.js';
import { credentialHash } from '../src/auth.js';
import { id } from '../src/store.js';

const accounts = [{ principalId: 'u', accountName: 'u', displayName: 'u', credentialHash: credentialHash('test') }];
const actor = { kind: 'user' as const, principalId: 'u', sessionId: '', csrfToken: '' };
const open = (directory: string, initialize = false) => new AiMoSessionService({ dataDirectory: directory, initialize, publicUrl: 'http://localhost', accounts });

/** Stores an artifact the way pre-pointer releases did: metadata and content, but no preview record. */
function legacy(service: AiMoSessionService, projectId: string, origin: Artifact['origin'], createdAt: string, options: { mediaType?: string; kind?: Artifact['kind']; content?: boolean } = {}): Artifact {
  const artifact = { artifactId: id(), version: 1, projectId, name: 'a', mediaType: options.mediaType ?? 'image/png', kind: options.kind ?? 'image', size: 1,
    contentHash: 'sha256:' + '0'.repeat(64), availability: 'available', origin, previewRefs: [], parentRefs: [], createdAt } as unknown as Artifact;
  service.store.put('artifact', artifact.artifactId + ':1', artifact);
  if (options.content !== false) writeFileSync(service.artifacts.path(artifact), 'x');
  return artifact;
}

function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-preview-backfill-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test('projects whose images predate the preview pointer get one at startup, once', async t => {
  const directory = fixture(t);
  const before = open(directory, true);
  const mixed = before.createProject(actor, 'mixed'), documents = before.createProject(actor, 'documents'), pinned = before.createProject(actor, 'pinned');
  const upload = legacy(before, mixed.projectId, 'uploaded', '2026-09-01T00:00:00Z');
  const generated = legacy(before, mixed.projectId, 'generated', '2026-09-02T00:00:00Z');
  legacy(before, mixed.projectId, 'generated', '2026-09-03T00:00:00Z', { content: false });
  legacy(before, documents.projectId, 'generated', '2026-09-02T00:00:00Z', { mediaType: 'application/json', kind: 'json' });
  const kept = legacy(before, pinned.projectId, 'generated', '2026-09-01T00:00:00Z');
  legacy(before, pinned.projectId, 'generated', '2026-09-05T00:00:00Z');
  before.store.put('project_preview', pinned.projectId, { generated: { artifactId: kept.artifactId, version: 1 } });
  before.store.delete('storage_meta', 'project_preview_backfill'); // As if written by a release without the backfill.
  await before.close();

  const after = open(directory);
  t.after(() => after.close());
  const ref = (artifact: Artifact) => ({ artifactId: artifact.artifactId, version: 1 });
  assert.deepEqual(after.store.get('project_preview', mixed.projectId), { uploaded: ref(upload), generated: ref(generated) }, 'newest usable image per slot; missing content is skipped');
  assert.equal(after.store.get('project_preview', documents.projectId), undefined, 'non-image results give no preview');
  assert.deepEqual(after.store.get('project_preview', pinned.projectId), { generated: ref(kept) }, 'an existing pointer is never overwritten');
  assert.deepEqual(after.store.get<{ filled: number }>('storage_meta', 'project_preview_backfill')?.filled, 1);
  const view = (projectId: string) => (withProjectPreview(after.store, after.project(actor, projectId), value => after.artifacts.get(value)) as { previewArtifactRef?: unknown }).previewArtifactRef;
  assert.deepEqual(view(mixed.projectId), ref(upload), 'the listing now carries the preview the reader prefers');
  assert.equal(view(documents.projectId), undefined);
  assert.equal(backfillProjectPreviews(after.store, value => after.artifacts.get(value)), 0, 'the fill runs once');
});
