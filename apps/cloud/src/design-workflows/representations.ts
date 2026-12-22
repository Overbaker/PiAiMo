// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { canonicalJson } from '@aimo/contracts';
import type { ArtifactRef, DesignRepresentationAnnotationList, DesignRepresentationAnnotationRecord, DesignRepresentationAnnotationSave, DesignRepresentationList, DesignRepresentationRecord, DesignRepresentationSave, JsonObject } from '@aimo/contracts';
import type { Actor } from '../auth.js';
import type { Artifacts } from '../artifacts.js';
import { CloudError, Store, digest, fail, now } from '../store.js';
import { restoreAnnotationView, validateDesignRepresentation, validateElementMappingDeclaration, type DesignAnnotation, type DesignRepresentation, type DesignViewBinding } from '../canvas/design-representation.js';
import { checked, recordKey, stableIdentity } from './inputs.js';

interface StoredRepresentation { representationId: string; projectId: string; version: number; contentHash: string; representation: DesignRepresentation; createdAt: string }
interface StoredAnnotation { annotationId: string; projectId: string; representationId: string; representationVersion: number; annotation: DesignAnnotation; createdAt: string }

const sameRef = (a: ArtifactRef, b: ArtifactRef) => a.artifactId === b.artifactId && a.version === b.version;

/**
 * Persisted model-derived views (task 5.3): plan/section/elevation/sheet representations keep their exact source
 * model version, units, coordinate transform, view/level/cut and page mapping; annotations are stored against one
 * exact representation version and are restored from what was stored, never from a screenshot position. Versions are
 * immutable, and one `viewId@viewVersion` names one view snapshot across the project. A preview never implies native
 * editability: without a verified element mapping the record reports visual reference only.
 */
export class DesignRepresentations {
  constructor(private readonly store: Store, private readonly authorize: (actor: Actor, projectId: string) => void, private readonly artifacts: Pick<Artifacts, 'authorize'>) {}

  private user(actor: Actor, projectId: string): void {
    if (actor.kind !== 'user') fail(403, 'representation_user_required', 'auth', 'A project user session is required.');
    stableIdentity(projectId); this.authorize(actor, projectId);
  }

  /** Every exact source the representation names: the model version and, for a sheet, the page document. */
  private sources(representation: DesignRepresentation): ArtifactRef[] {
    const refs = [representation.sourceRef.sourceModelRef, ...(representation.sheetPageMapping ? [representation.sheetPageMapping.sheetArtifactRef] : [])];
    return refs.filter((ref, index) => refs.findIndex(other => sameRef(other, ref)) === index).map(ref => ({ artifactId: ref.artifactId, version: ref.version }));
  }

  private sourceState(actor: Actor, projectId: string, ref: ArtifactRef): 'available' | 'unavailable' {
    try {
      const artifact = this.artifacts.authorize(actor, ref);
      if (artifact.projectId !== projectId) fail(403, 'representation_source_forbidden', 'auth', 'Representation sources must belong to this project.');
      return artifact.availability === 'available' ? 'available' : 'unavailable';
    } catch (error) {
      if (error instanceof CloudError && error.status === 403) throw error;
      if (error instanceof CloudError) return 'unavailable';
      throw error;
    }
  }

  /** View snapshots embedded in the representation, keyed by their project-wide `viewId@viewVersion` identity. */
  private views(representation: DesignRepresentation): DesignViewBinding[] {
    return [...(representation.viewBinding ? [representation.viewBinding] : []), ...(representation.sheetPageMapping?.viewports.map(viewport => viewport.viewSnapshot) ?? [])];
  }

  private view(representation: DesignRepresentation, annotation: DesignAnnotation): DesignViewBinding {
    const view = this.views(representation).find(value => value.viewId === annotation.targetViewId && value.viewVersion === annotation.targetViewVersion);
    if (!view) fail(409, 'annotation_view_mismatch', 'conflict', `Representation has no view ${annotation.targetViewId}@${annotation.targetViewVersion}.`);
    return view;
  }

  private record(actor: Actor, stored: StoredRepresentation): DesignRepresentationRecord {
    const status = validateElementMappingDeclaration(stored.representation.elementMapping);
    return checked<DesignRepresentationRecord>('DesignRepresentationRecord', {
      representationId: stored.representationId, projectId: stored.projectId, version: stored.version, contentHash: stored.contentHash,
      representation: structuredClone(stored.representation) as unknown as JsonObject,
      sources: this.sources(stored.representation).map(artifactRef => ({ artifactRef, availability: this.sourceState(actor, stored.projectId, artifactRef) })),
      componentEdit: { visualReferenceOnly: status.isVisualReferenceOnly, canDirectEditComponents: status.canDirectEditComponents },
      createdAt: stored.createdAt,
    });
  }

  save(actor: Actor, projectId: string, request: DesignRepresentationSave): DesignRepresentationRecord {
    checked('DesignRepresentationSave', request); this.user(actor, projectId);
    const representation = structuredClone(request.representation) as unknown as DesignRepresentation;
    validateDesignRepresentation(representation);
    stableIdentity(representation.representationId);
    const contentHash = digest(representation), requestHash = digest(request);
    return this.store.transaction(() => {
      const receiptKey = recordKey(projectId, actor.kind === 'user' ? actor.principalId : '', request.clientRequestId);
      const receipt = this.store.get<{ requestHash: string; representationId: string; version: number }>('design_representation_request', receiptKey);
      if (receipt) {
        if (receipt.requestHash !== requestHash) fail(409, 'representation_request_conflict', 'conflict', 'This request identity already saved different content.');
        return this.read(actor, projectId, receipt.representationId, receipt.version);
      }
      for (const ref of this.sources(representation)) if (this.sourceState(actor, projectId, ref) !== 'available') fail(409, 'representation_source_unavailable', 'conflict', 'Save a representation only against an available exact source version.');
      // One view identity names one snapshot for the whole project; a changed view needs a new viewVersion.
      for (const view of this.views(representation)) {
        const key = recordKey(projectId, view.viewId, view.viewVersion), hash = digest(view), known = this.store.get<{ hash: string }>('design_representation_view', key);
        if (known && known.hash !== hash) fail(409, 'representation_view_version_conflict', 'conflict', `View ${view.viewId}@${view.viewVersion} already names a different snapshot; save the changed view as a new viewVersion.`);
      }
      const headKey = recordKey(projectId, representation.representationId);
      const head = this.store.get<{ version: number }>('design_representation_head', headKey);
      const latest = head ? this.store.require<StoredRepresentation>('design_representation', recordKey(projectId, representation.representationId, head.version)) : undefined;
      let stored: StoredRepresentation;
      if (latest?.contentHash === contentHash) stored = latest;
      else {
        stored = { representationId: representation.representationId, projectId, version: (head?.version ?? 0) + 1, contentHash, representation, createdAt: now() };
        this.store.admit();
        this.store.put('design_representation', recordKey(projectId, stored.representationId, stored.version), stored);
        this.store.put('design_representation_head', headKey, { version: stored.version });
        for (const view of this.views(representation)) this.store.put('design_representation_view', recordKey(projectId, view.viewId, view.viewVersion), { hash: digest(view) });
      }
      this.store.put('design_representation_request', receiptKey, { requestHash, representationId: stored.representationId, version: stored.version });
      return this.record(actor, stored);
    });
  }

  read(actor: Actor, projectId: string, representationId: string, version: number): DesignRepresentationRecord {
    this.user(actor, projectId); stableIdentity(representationId);
    if (!Number.isSafeInteger(version) || version < 1) fail(400, 'representation_version_invalid', 'validation', 'An exact representation version is required.');
    const stored = this.store.get<StoredRepresentation>('design_representation', recordKey(projectId, representationId, version));
    if (!stored || stored.projectId !== projectId) fail(404, 'representation_not_found', 'validation', 'This representation version does not exist in the project.');
    return this.record(actor, stored);
  }

  /**
   * The latest version of each representation in the project, newest first; with a source, only those naming that
   * exact artifact version (model or sheet). Lets the canvas show what was saved for the model a card displays.
   */
  list(actor: Actor, projectId: string, source?: { artifactId: string; version?: number }): DesignRepresentationList {
    this.user(actor, projectId);
    if (source) stableIdentity(source.artifactId);
    const latest = new Map<string, StoredRepresentation>();
    for (const stored of this.store.all<StoredRepresentation>('design_representation')) {
      if (stored.projectId !== projectId) continue;
      const known = latest.get(stored.representationId);
      if (!known || known.version < stored.version) latest.set(stored.representationId, stored);
    }
    const matches = [...latest.values()].filter(stored => !source || this.sources(stored.representation).some(ref => ref.artifactId === source.artifactId && (source.version === undefined || ref.version === source.version)))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.representationId.localeCompare(b.representationId)).slice(0, 200);
    return checked<DesignRepresentationList>('DesignRepresentationList', { representations: matches.map(stored => this.record(actor, stored)) });
  }

  /** Every annotation stored on one exact representation version, each restored from that stored version. */
  listAnnotations(actor: Actor, projectId: string, representationId: string, version: number): DesignRepresentationAnnotationList {
    const target = this.read(actor, projectId, representationId, version), representation = target.representation as unknown as DesignRepresentation;
    const annotations = this.store.all<StoredAnnotation>('design_representation_annotation')
      .filter(stored => stored.projectId === projectId && stored.representationId === representationId && stored.representationVersion === version)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.annotationId.localeCompare(b.annotationId)).slice(0, 500)
      .map(stored => ({ ...structuredClone(stored), annotation: stored.annotation as unknown as JsonObject, restored: JSON.parse(JSON.stringify(restoreAnnotationView(stored.annotation, this.view(representation, stored.annotation)))) as JsonObject }));
    return checked<DesignRepresentationAnnotationList>('DesignRepresentationAnnotationList', { annotations });
  }

  /** Stores an annotation against one exact representation version; it must restore against that version's view. */
  annotate(actor: Actor, projectId: string, representationId: string, version: number, request: DesignRepresentationAnnotationSave): DesignRepresentationAnnotationRecord {
    checked('DesignRepresentationAnnotationSave', request);
    const target = this.read(actor, projectId, representationId, version);
    const representation = target.representation as unknown as DesignRepresentation, annotation = structuredClone(request.annotation) as unknown as DesignAnnotation;
    const restored = restoreAnnotationView(annotation, this.view(representation, annotation));
    stableIdentity(annotation.annotationId);
    return this.store.transaction(() => {
      const key = recordKey(projectId, representationId, version, annotation.annotationId);
      const prior = this.store.get<StoredAnnotation>('design_representation_annotation', key);
      if (prior) {
        if (canonicalJson(prior.annotation) !== canonicalJson(annotation)) fail(409, 'annotation_conflict', 'conflict', 'This annotation identity already names different content on this representation version.');
        return this.readAnnotation(actor, projectId, representationId, version, annotation.annotationId);
      }
      const stored: StoredAnnotation = { annotationId: annotation.annotationId, projectId, representationId, representationVersion: version, annotation, createdAt: now() };
      this.store.admit(); this.store.put('design_representation_annotation', key, stored);
      return checked<DesignRepresentationAnnotationRecord>('DesignRepresentationAnnotationRecord', { ...structuredClone(stored), annotation: stored.annotation as unknown as JsonObject, restored: JSON.parse(JSON.stringify(restored)) as JsonObject });
    });
  }

  /** Restores a stored annotation from the stored representation version, not from any current view. */
  readAnnotation(actor: Actor, projectId: string, representationId: string, version: number, annotationId: string): DesignRepresentationAnnotationRecord {
    const target = this.read(actor, projectId, representationId, version); stableIdentity(annotationId);
    const stored = this.store.get<StoredAnnotation>('design_representation_annotation', recordKey(projectId, representationId, version, annotationId));
    if (!stored) fail(404, 'annotation_not_found', 'validation', 'This annotation does not exist on the representation version.');
    const representation = target.representation as unknown as DesignRepresentation;
    const restored = restoreAnnotationView(stored.annotation, this.view(representation, stored.annotation));
    return checked<DesignRepresentationAnnotationRecord>('DesignRepresentationAnnotationRecord', { ...structuredClone(stored), annotation: stored.annotation as unknown as JsonObject, restored: JSON.parse(JSON.stringify(restored)) as JsonObject });
  }
}
