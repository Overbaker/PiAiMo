// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { DesignBasisSnapshot, DesignCriterion, ProjectFileList } from '@aimo/contracts';
import type { Actor } from '../auth.js';
import type { Artifacts } from '../artifacts.js';
import type { ProjectFilesHttp } from '../workspace/project-files-http.js';
import type { DesignBasisReadResult } from './basis-reader.js';
import { designDigest } from './model.js';
import { CloudError } from '../store.js';
import type { StoryboardRef, StoryboardResolvedSource } from './storyboard.js';

export interface StoryboardResolverOptions {
  actor: Actor;
  projectId: string;
  artifacts: Pick<Artifacts, 'authorize'>;
  files: ProjectFilesHttp;
  /** Already authorized project scope; historical definitions come from frozen run inputs. */
  basis: DesignBasisReadResult;
  historicalCriteria?: readonly DesignCriterion[];
  historicalBases?: readonly DesignBasisSnapshot[];
  /** Optional existing authorized decision receipt adapter. Narrative prose is not a receipt. */
  resolveDecision?: (ref: StoryboardRef) => Promise<StoryboardResolvedSource | undefined>;
}

/** Never falls forward from a missing pinned version to the latest source. */
export function createStoryboardResolver(options: StoryboardResolverOptions): (ref: StoryboardRef) => Promise<StoryboardResolvedSource | undefined> {
  const { actor, projectId, artifacts, files, basis } = options;
  return async ref => {
    if (ref.projectId !== projectId || basis.scope.projectId !== projectId) return undefined;
    if (ref.kind === 'artifact') {
      if (!/^[1-9]\d*$/.test(ref.version) || !Number.isSafeInteger(Number(ref.version))) return undefined;
      const artifact = artifacts.authorize(actor, { artifactId: ref.id, version: Number(ref.version) });
      if (artifact.projectId !== projectId || artifact.availability !== 'available') return undefined;
      return { ref, title: artifact.name, evidenceRefs: [artifact.artifactId + ':' + artifact.version] };
    }
    if (ref.kind === 'criterion') {
      const definition = [...basis.criteria, ...(options.historicalCriteria ?? []), ...(options.historicalBases ?? []).filter(snapshot => snapshot.scope.projectId === projectId).flatMap(snapshot => snapshot.criteria)].find(c => c.criterionId === ref.id && c.definitionDigest === ref.version);
      if (!definition || definition.targets.some(t => t.projectId !== projectId)) return undefined;
      return { ref, title: definition.source.title ?? definition.criterionId, text: JSON.stringify(definition.method) };
    }
    if (ref.kind === 'decision') {
      const decision = await options.resolveDecision?.(ref);
      if (!decision || decision.ref.projectId !== projectId || decision.ref.kind !== ref.kind || decision.ref.id !== ref.id || decision.ref.version !== ref.version) return undefined;
      return decision;
    }
    let path: string;
    let title: string;
    if (ref.kind === 'direction') {
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(ref.id)) return undefined;
      path = 'openspec/changes/' + ref.id + '/design.md';
      title = ref.id;
    } else {
      for (const snapshot of [basis, ...(options.historicalBases ?? [])]) {
        if (snapshot.scope.projectId !== projectId) continue;
        const pinned = snapshot.requirements?.find(requirement => requirement.requirementId === ref.id && snapshot.sourceRefs.some(source => source.path === requirement.source.path && source.digest === ref.version));
        if (pinned) return { ref, title: pinned.title, text: pinned.text };
      }
      const requirement = basis.criteria.find(c => c.requirementId === ref.id && basis.sourceRefs.some(s => s.path === c.source.path && s.digest === ref.version));
      if (!requirement) return undefined;
      path = requirement.source.path;
      title = requirement.source.title ?? requirement.requirementId;
    }
    let result;
    try { result = await files.handle('getProjectFileContent', actor, { id: projectId }, new URLSearchParams({ path })); }
    catch (error) {
      if (ref.kind !== 'direction' || !(error instanceof CloudError) || error.error.code !== 'project_path_not_found') throw error;
      const archive = await files.handle('listProjectFiles', actor, { id: projectId }, new URLSearchParams({ path: 'openspec/changes/archive' }));
      if (archive.kind !== 'json') return undefined;
      const listing = archive.value as ProjectFileList;
      if (listing.truncated || !Array.isArray(listing.entries)) return undefined;
      const candidates = listing.entries.filter(entry => entry.type === 'directory' && /^\d{4}-\d{2}-\d{2}-/.test(entry.name) && entry.name.slice(11) === ref.id);
      if (candidates.length > 100) return undefined;
      for (const entry of candidates) {
        try {
          const saved = await files.handle('getProjectFileContent', actor, { id: projectId }, new URLSearchParams({ path: 'openspec/changes/archive/' + entry.name + '/design.md' }));
          if (saved.kind === 'bytes' && designDigest(saved.bytes.toString('utf8')) === ref.version) return { ref, title, text: saved.bytes.toString('utf8') };
        } catch (missing) { if (!(missing instanceof CloudError) || missing.error.code !== 'project_path_not_found') throw missing; }
      }
      return undefined;
    }
    if (result.kind !== 'bytes') return undefined;
    const content = result.bytes.toString('utf8');
    if (designDigest(content) !== ref.version) return undefined;
    // The exact file is the source, rather than an invented extraction of a design reason.
    return { ref, title, text: content };
  };
}
