// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ArtifactRef } from '@aimo/contracts';
import { Store, fail } from '../store.js';

/**
 * Reference authorization for delegated work.
 *
 * A child can read only the artifacts handed to it. When a delegation, correction or steer names an artifact
 * in its text without handing it over, the child meets `Artifact was not delegated to this task` mid-task and
 * carries on without it (2026-09-24, `48bf8704`/`14cba8a9`). The check runs before any child of the batch
 * starts: every UUID in the text that is an artifact id of this service must be among the supplied refs or be
 * authorized by the caller's predicate, otherwise the whole batch is refused and the missing ids are listed.
 *
 * UUIDs that are not artifact ids (object GUIDs, target references, execution ids) are not references here.
 */
// No left boundary: model text glues ids to words (`instance8d66f616-…`); the scan still anchors on the 8-4-4-4-12 shape.
const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![0-9a-f])/gi;
/** Extra authorization beyond the supplied refs (for example, artifacts accepted earlier in the continuation chain). */
export type ReferenceAuthorized = (artifactId: string) => boolean;

export function mentionedUuids(texts: readonly (string | undefined)[]): string[] {
  const found = new Set<string>();
  for (const text of texts) if (text) for (const match of text.matchAll(uuid)) found.add(match[0].toLowerCase());
  return [...found];
}
function isArtifact(store: Store, artifactId: string): boolean {
  return !!store.db.prepare('SELECT 1 FROM records WHERE bucket=? AND id>=? AND id<? LIMIT 1').get('artifact', artifactId + ':', artifactId + ':￿');
}
/** Artifact ids named in `texts` that are neither in `refs` nor authorized, in order of first mention. */
export function unauthorizedArtifactIds(store: Store, texts: readonly (string | undefined)[], refs: readonly ArtifactRef[], authorized?: ReferenceAuthorized): string[] {
  const supplied = new Set(refs.map(ref => ref.artifactId.toLowerCase()));
  return mentionedUuids(texts).filter(artifactId => !supplied.has(artifactId) && isArtifact(store, artifactId) && !authorized?.(artifactId));
}
/** Refuse the whole batch before anything starts when any text names an artifact its child cannot read. */
export function requireAuthorizedReferences(store: Store, entries: readonly { texts: readonly (string | undefined)[]; refs: readonly ArtifactRef[] }[], authorized?: ReferenceAuthorized): void {
  const missing = [...new Set(entries.flatMap(entry => unauthorizedArtifactIds(store, entry.texts, entry.refs, authorized)))];
  if (missing.length) fail(409, 'worker_reference_unauthorized', 'validation', 'The text names artifacts this child is not given: ' + missing.join(', ') + '. Add each as an exact ArtifactRef in inputRefs (or remove the mention). No child was started or steered.', { field: 'inputRefs' });
}
