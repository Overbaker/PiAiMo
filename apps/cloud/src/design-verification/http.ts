// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { Actor } from '../auth.js';
import type { CloudServices } from '../services/index.js';
type AiMoSessionService = Pick<CloudServices, 'store' | 'auth' | 'artifacts' | 'devices' | 'project' | 'options' | 'getRun' | 'getExecutionResult' | 'getWorkingSet'>;
import type { RunRecord } from '../records.js';
import { ProjectFilesHttp } from '../workspace/project-files-http.js';
import { serviceFor } from './service.js';
import { designDigest } from './model.js';
import { readStoryboard } from './storyboard-reader.js';
import { createStoryboardResolver } from './storyboard-resolver.js';
import type { StoryboardCurrentCriterion } from './storyboard.js';
import type { DesignVerificationEvidence, VisualObligation } from '@aimo/contracts';
import { fail } from '../store.js';
import { readHumanReviewReceipt } from './human-review.js';
import { readHostHumanReviewReceipt } from './host-human-review.js';

export function readDesignEvidenceHttp(sessions: AiMoSessionService, actor: Actor, projectId: string, reference: string): DesignVerificationEvidence {
  sessions.project(actor, projectId);
  if (reference.startsWith('host-question:')) {
    const receipt = readHostHumanReviewReceipt(sessions, actor, projectId, reference.slice('host-question:'.length));
    if (receipt) return { reference, kind: 'human_review', humanReview: receipt, artifactRefs: receipt.binding.artifactRefs ?? [] };
    return fail(404, 'design_evidence_unavailable', 'validation', 'Design evidence is unavailable in this project.');
  }
  if (reference.startsWith('input-answer:')) {
    const receipt = readHumanReviewReceipt(sessions, actor, projectId, reference.slice('input-answer:'.length));
    if (receipt) return { reference, kind: 'human_review', humanReview: receipt, artifactRefs: receipt.binding.artifactRefs ?? [] };
    return fail(404, 'design_evidence_unavailable', 'validation', 'Design evidence is unavailable in this project.');
  }
  if (reference.startsWith('execution:')) {
    const executionId = reference.slice('execution:'.length);
    const result = sessions.getExecutionResult(actor, executionId);
    const record = sessions.store.get<import('../records.js').ExecutionRecord>('execution', executionId);
    if (record?.submit.projectId !== projectId) fail(404, 'design_evidence_unavailable', 'validation', 'Design evidence is unavailable in this project.');
    return { reference, kind: 'execution', executionId, artifactRefs: result.snapshot.artifactRefs.filter(ref => sessions.artifacts.authorize(actor, ref).projectId === projectId) };
  }
  if (reference.startsWith('visual-review:')) {
    const reviewId = reference.slice('visual-review:'.length);
    for (const obligation of sessions.store.all<VisualObligation>('visual_obligation')) {
      const review = obligation.reviews.find(value => value.reviewId === reviewId);
      if (!review) continue;
      const record = sessions.getRun(actor, review.runId);
      if (record.projectId !== projectId) break;
      const artifactRefs = [...obligation.referenceRefs, ...(review.previewRef ? [review.previewRef] : [])];
      for (const ref of artifactRefs) if (sessions.artifacts.authorize(actor, ref).projectId !== projectId) fail(404, 'design_evidence_unavailable', 'validation', 'Design evidence is unavailable in this project.');
      return { reference, kind: 'visual_review', review, ...(review.captureExecutionId ? { executionId: review.captureExecutionId } : {}), artifactRefs };
    }
  }
  return fail(404, 'design_evidence_unavailable', 'validation', 'Design evidence is unavailable in this project.');
}

export async function readDesignVerificationHttp(sessions: AiMoSessionService, actor: Actor, projectId: string, directionId?: string) {
  return serviceFor(sessions).read(actor, projectId, directionId);
}

export async function readDesignStoryboardHttp(sessions: AiMoSessionService, actor: Actor, projectId: string, directionId?: string) {
  const service = serviceFor(sessions), basis = await service.basis(actor, projectId, directionId);
  const projection = service.project(actor, basis);
  const files = new ProjectFilesHttp(sessions, sessions.options.projectWorkspace);
  const historicalBases = sessions.store.all<RunRecord>('run').filter(run => run.projectId === projectId && actor.kind === 'user' && run.principalId === actor.principalId)
    .flatMap(run => run.run.frozenInput.designBasis ? [run.run.frozenInput.designBasis] : []);
  const resolver = createStoryboardResolver({ actor, projectId, artifacts: sessions.artifacts, files, basis, historicalBases,
    resolveDecision: async ref => {
      const receipt = ref.id.startsWith('host-question:')
        ? readHostHumanReviewReceipt(sessions, actor, projectId, ref.id.slice('host-question:'.length))
        : readHumanReviewReceipt(sessions, actor, projectId, ref.id.replace(/^input-answer:/, ''));
      if (!receipt || designDigest(receipt) !== ref.version) return undefined;
      // Typed review is a real decision, but it does not establish adoption or a
      // design rationale. Ordinary answers such as units/file names are excluded.
      return { ref, title: '人工审查决定', confirmedDecision: true, text: `${receipt.prompt}\n${receipt.decision === 'pass' ? '人工审查：满足要求' : '人工审查：需要修改'}` };
    } });
  const current = new Map<string, StoryboardCurrentCriterion>(projection.evaluations.map(value => [value.criterionId, {
    criterionId: value.criterionId, definitionDigest: value.definitionDigest, verdict: value.verdict, reasonCode: value.reasonCode, evidenceRefs: value.evidenceRefs,
  }]));
  const storyboard = await readStoryboard(files, actor, projectId, resolver, current);
  sessions.project(actor, projectId);
  return storyboard;
}
