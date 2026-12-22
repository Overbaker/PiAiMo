// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { Artifact, ArtifactRef, CanvasModelGenerationOrigin, CanvasModelGenerationPlacement, CanvasPlacement, CanvasTaskArea } from '@aimo/contracts';
import { assertContract } from '@aimo/contracts';
import type { Actor } from '../auth.js';
import type { DesignResourceGraph } from '../design-workflows/resource-graph.js';
import type { ProjectResource } from '../design-workflows/model.js';
import { CloudError, type Store, now } from '../store.js';

/** What the placement needs to know about one finished canvas generation. */
export interface FinishedCanvasGeneration {
  jobId: string; projectId: string; principalId: string; sourceRef: ArtifactRef; resultRef: ArtifactRef; page?: number; creditsConsumed?: number; origin?: CanvasModelGenerationOrigin;
}

export const RESULT_CARD = { width: 340, height: 250, gap: 40 } as const;
export const generationRelationId = (jobId: string): string => `model-generation-${jobId}`;
/** Stable across retries and restarts, so the web placeholder and the placed card share one identity. */
export const generationPlacementId = (jobId: string): string => `generation-${jobId}`;
const sameRef = (a: ArtifactRef | undefined, b: ArtifactRef): boolean => !!a && a.artifactId === b.artifactId && a.version === b.version;

/** Where the result card goes: right of the source card, in the same group coordinates. */
export function resultPosition(anchor: Pick<CanvasPlacement, 'position' | 'width'>): { x: number; y: number } {
  return { x: anchor.position.x + anchor.width + RESULT_CARD.gap, y: anchor.position.y };
}

/**
 * Canvas 11.8 service-side completion: when a canvas generation succeeds, its GLB card is placed once beside the source
 * card it was started from and a confirmed `iterated_from` intent link (result -> source) is saved once. It runs in the
 * service (no browser needs to be open), inside one store transaction, and is idempotent: a replay after a restart, a
 * second completion signal or an explicit retry finds the placement and the relation it made and changes nothing.
 * Like run output projection it appends to the area (area revision only, not the board revision), so an open browser
 * rebases its own pending edit on top of it.
 */
export class CanvasGenerationPlacer {
  constructor(private readonly store: Store, private readonly graph: DesignResourceGraph) {}

  place(job: FinishedCanvasGeneration): CanvasModelGenerationPlacement {
    const actor: Actor = { kind: 'user', principalId: job.principalId, sessionId: '', csrfToken: '' };
    try {
      return this.store.transaction(() => this.placeOnce(actor, job));
    } catch (error) {
      return { state: 'failed', errorCode: error instanceof CloudError ? error.error.code : 'model_generation_placement_failed', at: now() };
    }
  }

  private placeOnce(actor: Actor, job: FinishedCanvasGeneration): CanvasModelGenerationPlacement {
    const areas = this.store.byProject<CanvasTaskArea>('canvas_task_area', job.projectId);
    const resources = this.store.byProject<ProjectResource>('design_resource', job.projectId);
    const shows = (placement: CanvasPlacement, ref: ArtifactRef): boolean => {
      const r = placement.resourceRef;
      if (r.kind === 'artifact') return r.resourceId === ref.artifactId && r.version === ref.version;
      return r.kind === 'resource' && sameRef(resources.find(value => value.resourceId === r.resourceId)?.artifactRef, ref);
    };
    // The anchor: the placement the request came from, else another placement of the same source card (origin area first).
    const originArea = job.origin && areas.find(area => area.areaId === job.origin!.areaId);
    let area = originArea, anchor = originArea?.placements.find(value => value.placementId === job.origin!.placementId && shows(value, job.sourceRef));
    if (!anchor) for (const candidate of [...(originArea ? [originArea] : []), ...areas.filter(value => value !== originArea)]) {
      const found = candidate.placements.find(value => shows(value, job.sourceRef));
      if (found) { area = candidate; anchor = found; break; }
    }
    if (!area) return { state: 'failed', errorCode: 'model_generation_area_missing', at: now() };

    const sourceResource = anchor?.resourceRef.kind === 'resource' ? anchor.resourceRef.resourceId : this.artifactResource(actor, job.projectId, job.sourceRef, resources);
    const resultResource = this.artifactResource(actor, job.projectId, job.resultRef, resources);

    // The result card: an existing placement of the result wins (never a second card), else a new one beside the anchor.
    let placementId = area.placements.find(value => shows(value, job.resultRef) || value.resourceRef.kind === 'resource' && value.resourceRef.resourceId === resultResource)?.placementId;
    if (!placementId) {
      if (area.placements.length >= 2000) return { state: 'failed', errorCode: 'canvas_placement_limit', at: now() };
      placementId = generationPlacementId(job.jobId);
      const position = anchor ? resultPosition(anchor) : freeSlot(area);
      const placement: CanvasPlacement = { placementId, resourceRef: { kind: 'artifact', resourceId: job.resultRef.artifactId, version: job.resultRef.version, pageId: 'page-1' }, position, width: RESULT_CARD.width, height: RESULT_CARD.height, collapsed: false, locked: false,
        ...(anchor?.parentPlacementId ? { parentPlacementId: anchor.parentPlacementId } : {}) };
      const next: CanvasTaskArea = { ...area, placements: [...area.placements, placement], revision: area.revision + 1, updatedAt: now() };
      assertContract('CanvasTaskArea', next); this.store.admit(); this.store.put('canvas_task_area', area.areaId, next);
    }

    // The link: confirmed `iterated_from` from the result to its source, saved once under a relation id derived from the job.
    const relationId = generationRelationId(job.jobId);
    let errorCode: string | undefined;
    if (!this.store.get('design_graph_relation', relationId)) {
      try {
        this.graph.relate(actor, job.projectId, { relationId, kind: 'references', sourceResourceId: resultResource, targetResourceId: sourceResource, purpose: 'iterated_from', provenance: 'user',
          note: `Tripo 三维生成${job.page ? ` · 第 ${job.page} 页` : ''}${job.creditsConsumed !== undefined ? ` · ${job.creditsConsumed} credits` : ''}` });
      } catch (error) {
        // The card stays placed; a link the service may not save (e.g. a source card in the trash) is reported, not retried forever.
        if (!(error instanceof CloudError)) throw error;
        errorCode = error.error.code;
      }
    }
    return { state: 'placed', areaId: area.areaId, placementId, resultResourceId: resultResource, sourceResourceId: sourceResource, ...(errorCode ? { errorCode } : { relationId }), at: now() };
  }

  /** The project resource of an exact artifact version: the existing one, else `artifact:<id>:v<version>` (the web's naming). */
  private artifactResource(actor: Actor, projectId: string, ref: ArtifactRef, resources: ProjectResource[]): string {
    const existing = resources.find(value => !value.sourceResourceId && !value.trashedAt && sameRef(value.artifactRef, ref))
      ?? resources.find(value => !value.sourceResourceId && sameRef(value.artifactRef, ref));
    if (existing) return existing.resourceId;
    const artifact = this.store.require<Artifact>('artifact', `${ref.artifactId}:${ref.version}`);
    const created = this.graph.create(actor, projectId, 'artifact', artifact.name.slice(0, 160) || 'model', `artifact:${ref.artifactId}:v${ref.version}`, ref);
    resources.push(created); return created.resourceId;
  }
}

/** First free grid slot (the run output projection's rule) when the source card is no longer on the canvas. */
function freeSlot(area: CanvasTaskArea): { x: number; y: number } {
  const { width, height } = RESULT_CARD;
  for (let slot = 0; slot < 10000; slot++) {
    const position = { x: (slot % 4) * 390, y: Math.floor(slot / 4) * 290 };
    if (!area.placements.some(other => !other.parentPlacementId && position.x < other.position.x + other.width && position.x + width > other.position.x && position.y < other.position.y + other.height && position.y + height > other.position.y)) return position;
  }
  return { x: 0, y: 0 };
}
