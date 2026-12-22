// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { Artifact, ArtifactRef, Project } from '@aimo/contracts';
import type { Store } from './store.js';

/**
 * Per-project thumbnail pointer. Writers keep one small record per project so project
 * listing reads one row per project instead of scanning artifacts. Readers revalidate the
 * pointed artifact in O(1) and omit the field when nothing valid remains; legacy projects
 * without a record simply have no preview.
 */
interface ProjectPreviewRecord { deliverable?: ArtifactRef; uploaded?: ArtifactRef; generated?: ArtifactRef; }
const bucket = 'project_preview';
const refOf = (artifact: Pick<Artifact, 'artifactId' | 'version'>): ArtifactRef => ({ artifactId: artifact.artifactId, version: artifact.version });

/** Raster/vector images the browser renders directly from a preview ticket; PDFs need page rendering and are excluded. */
export function imagePreviewable(artifact: Pick<Artifact, 'kind' | 'mediaType'>): boolean {
  // SVG previews are octet-stream bytes an <img> cannot show; the canvas renders them from a blob instead.
  const media = artifact.mediaType.toLowerCase();
  return (artifact.kind === 'image' || artifact.kind === 'drawing2d') && media.startsWith('image/') && !media.startsWith('image/svg');
}

/** Call inside the transaction that commits an available artifact. */
export function noteArtifactPreview(store: Store, artifact: Artifact): void {
  if (artifact.availability !== 'available' || !imagePreviewable(artifact)) return;
  const record = store.get<ProjectPreviewRecord>(bucket, artifact.projectId) ?? {};
  record[artifact.origin === 'uploaded' ? 'uploaded' : 'generated'] = refOf(artifact);
  store.put(bucket, artifact.projectId, record);
}

/** Call when a run's deliverables are verified; the last previewable deliverable wins. */
export function noteDeliverablePreview(store: Store, projectId: string, deliverables: Artifact[]): void {
  const latest = deliverables.filter(a => a.projectId === projectId && a.availability === 'available' && imagePreviewable(a)).at(-1);
  if (!latest) return;
  const record = store.get<ProjectPreviewRecord>(bucket, projectId) ?? {};
  record.deliverable = refOf(latest);
  store.put(bucket, projectId, record);
}

/**
 * Projects the preview pointer onto a project the caller has already authorized.
 * `resolve` must return the presented artifact (throwing when missing or content is gone).
 */
export function withProjectPreview(store: Store, project: Project, resolve: (ref: ArtifactRef) => Artifact): Project {
  const record = store.get<ProjectPreviewRecord>(bucket, project.projectId);
  if (!record) return project;
  const valid = (ref: ArtifactRef | undefined, deliverable: boolean): boolean => {
    if (!ref) return false;
    try {
      const artifact = resolve(ref);
      return artifact.projectId === project.projectId && artifact.availability === 'available' && imagePreviewable(artifact)
        && (deliverable ? artifact.presentation === 'deliverable' : artifact.presentation !== 'evidence');
    } catch { return false; }
  };
  const previewArtifactRef = valid(record.deliverable, true) ? record.deliverable : valid(record.uploaded, false) ? record.uploaded : valid(record.generated, false) ? record.generated : undefined;
  return previewArtifactRef ? { ...project, previewArtifactRef: refOf(previewArtifactRef) } : project;
}

const backfillMarker = 'project_preview_backfill';

/**
 * One-time fill for projects whose images predate the pointer. For each project without a record it
 * keeps, per slot, the newest image the reader would accept (`resolve` must be the same presenter
 * the reader uses), so listing stays one row per project. Existing records are never overwritten.
 * Returns how many projects were filled; later calls do nothing.
 */
export function backfillProjectPreviews(store: Store, resolve: (ref: ArtifactRef) => Artifact): number {
  if (store.get('storage_meta', backfillMarker) !== undefined) return 0;
  return store.transaction(() => {
    const newest = new Map<string, ProjectPreviewRecord>();
    const images = store.all<Artifact>('artifact').filter(artifact => artifact.availability === 'available' && imagePreviewable(artifact))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    for (const stored of images) {
      if (store.get(bucket, stored.projectId) !== undefined || store.get('project', stored.projectId) === undefined) continue;
      let artifact: Artifact;
      try { artifact = resolve(refOf(stored)); } catch { continue; } // Content gone: the reader would reject it too.
      if (artifact.presentation === 'evidence') continue;
      const record = newest.get(artifact.projectId) ?? {};
      record[artifact.origin === 'uploaded' ? 'uploaded' : 'generated'] = refOf(artifact);
      if (artifact.presentation === 'deliverable') record.deliverable = refOf(artifact);
      newest.set(artifact.projectId, record);
    }
    for (const [projectId, record] of newest) store.put(bucket, projectId, record);
    store.put('storage_meta', backfillMarker, { filled: newest.size, at: new Date().toISOString() });
    return newest.size;
  });
}
