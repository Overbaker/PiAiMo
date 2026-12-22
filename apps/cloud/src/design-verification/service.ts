// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { CompletionUnmet, DesignBasisSnapshot, DesignCriterion, DesignEvaluation, DesignVerificationProjection, GhAnchorRecord, RunIntent } from '@aimo/contracts';
import type { Actor } from '../auth.js';
import type { CloudServices } from '../services/index.js';
type AiMoSessionService = Pick<CloudServices, 'store' | 'auth' | 'artifacts' | 'devices' | 'project' | 'options' | 'getRun' | 'getExecutionResult' | 'getWorkingSet'>;
import type { RunRecord } from '../records.js';
import type { ProjectResource } from '../design-workflows/model.js';
import { fail } from '../store.js';
import { readDesignBasis, type DesignBasisReadResult } from './basis-reader.js';
import { loadDesignSources } from './source-reader.js';
import { designEvaluationFingerprint, designVerificationCounts, type AuthorizedDesignEvidence } from './model.js';
import { evaluateDesignCriterion } from './evaluate.js';
import { collectDesignEvidence } from './evidence-adapters.js';
import { DesignDependencyIndex } from './dependencies.js';
import { DesignEvidenceSnapshot } from './evidence-snapshot.js';

export function designVerificationEnabled(value = process.env.AIMO_DESIGN_VERIFICATION): boolean {
  return value === undefined || !['0', 'false', 'off'].includes(value.trim().toLowerCase());
}

/** Files own design intent; this service only composes authorized facts. It never dispatches host work. */
export class DesignVerificationService {
  constructor(private readonly sessions: AiMoSessionService,
    private readonly sources = loadDesignSources,
    private readonly evidence = collectDesignEvidence) {}

  async basis(actor: Actor, projectId: string, directionId?: string): Promise<DesignBasisReadResult> {
    this.sessions.project(actor, projectId);
    if (!designVerificationEnabled()) fail(503, 'design_verification_disabled', 'capability', 'Design verification admission is disabled.');
    const files = await this.sources(this.sessions.options.projectWorkspace, projectId, directionId);
    this.sessions.project(actor, projectId);
    return readDesignBasis({ projectId, files, directionId });
  }

  async read(actor: Actor, projectId: string, directionId?: string): Promise<DesignVerificationProjection> {
    return this.project(actor, await this.basis(actor, projectId, directionId));
  }

  async freezeInput(actor: Actor, projectId: string, input: RunIntent): Promise<RunIntent> {
    if (input.designBasis) fail(400, 'design_basis_server_owned', 'validation', 'Frozen design basis is created by the service, not submitted by a client.');
    if (!input.designVerification) return input;
    const basis = await this.basis(actor, projectId, input.designVerification.directionId);
    const selected = input.designVerification.criterionIds;
    if (selected && (input.designVerification.mode !== 'study' || selected.some(id => !basis.criteria.some(criterion => criterion.criterionId === id)))) fail(400, 'design_criterion_scope_invalid', 'validation', 'Selected checks must name defined criteria in a study; delivery uses the complete accepted scope.');
    const criteria = basis.criteria.filter(criterion => !selected || selected.includes(criterion.criterionId)).map(criterion => this.currentCriterion(actor, projectId, criterion));
    const snapshot: DesignBasisSnapshot = { scope: basis.scope, criteria, coverage: basis.coverage, sourceRefs: basis.sourceRefs, requirements: basis.requirements };
    return { ...input, designBasis: snapshot };
  }

  /** This is also used for accepted snapshots when new admission is switched off. */
  project(actor: Actor, basis: DesignBasisSnapshot | DesignBasisReadResult, now = new Date()): DesignVerificationProjection {
    const projectId = basis.scope.projectId;
    this.sessions.project(actor, projectId);
    const issues = 'issues' in basis ? [...basis.issues] : [];
    const criteria = basis.criteria.map(criterion => this.currentCriterion(actor, projectId, criterion));
    const dependencies = new DesignDependencyIndex();
    for (const criterion of basis.criteria) dependencies.register(criterion.criterionId, criterion.targets.flatMap(target => [
      { identity: `target:${target.resourceId}`, version: target.version, kind: 'target' as const },
      ...(target.anchorId ? [{ identity: `binding:${target.anchorId}`, version: target.bindingRevision ?? '', kind: 'binding' as const }] : []),
    ]));
    const changed = new Map<string, string>();
    for (const criterion of criteria) for (const target of criterion.targets) {
      for (const item of dependencies.affected({ identity: `target:${target.resourceId}`, version: target.version })) changed.set(item.criterionId, item.reasonCode);
      if (target.anchorId) for (const item of dependencies.affected({ identity: `binding:${target.anchorId}`, version: target.bindingRevision ?? '' })) changed.set(item.criterionId, item.reasonCode);
    }
    const anchors: NonNullable<DesignVerificationProjection['anchors']> = [];
    const historical = this.sessions.store.all<RunRecord>('run').filter(run => run.projectId === projectId && run.principalId === (actor.kind === 'user' ? actor.principalId : ''));
    const evidenceSnapshot = this.evidence === collectDesignEvidence ? new DesignEvidenceSnapshot(this.sessions, actor, basis.scope) : undefined;
    const evaluations = criteria.map(criterion => {
      const collected = this.evidence(this.sessions, actor, projectId, criterion, basis.scope, now, evidenceSnapshot);
      anchors.push(...collected.anchors);
      const evidence = collected.evidence;
      const previous = this.previousEvaluation(criterion, basis, historical, evidence);
      const evaluation = evaluateDesignCriterion({ scope: basis.scope, criterion, evidence, previous, now });
      if (evaluation.verdict === 'stale' && previous?.definitionDigest !== criterion.definitionDigest) evaluation.reasonCode = 'definition_changed';
      else if (evaluation.verdict === 'stale' && changed.has(criterion.criterionId)) evaluation.reasonCode = changed.get(criterion.criterionId)!;
      return evaluation;
    });
    const counts = designVerificationCounts(criteria, evaluations);
    const ready = ['complete', 'known-none'].includes(basis.coverage) && !issues.length &&
      counts.required.violated + counts.required.unknown + counts.required.stale === 0;
    for (const criterion of criteria) for (const target of criterion.targets) if (target.anchorId && !anchors.some(anchor => anchor.target.anchorId === target.anchorId && anchor.target.resourceId === target.resourceId)) anchors.push({ target, resolution: 'unknown', freshness: 'unavailable' });
    return { scope: basis.scope, criteria, evaluations, coverage: basis.coverage, counts, readiness: ready ? 'ready' : 'unresolved', issues, ...(basis.requirements ? { requirements: basis.requirements } : {}),
      generatedAt: now.toISOString(), anchors: [...new Map(anchors.map(anchor => [JSON.stringify(anchor.target), anchor])).values()] };
  }

  /** Live identities follow observations; immutable file/artifact references remain pinned. */
  private currentCriterion(actor: Actor, projectId: string, criterion: DesignCriterion): DesignCriterion {
    const targets = criterion.targets.map(target => {
      if (target.projectId !== projectId) fail(403, 'design_target_forbidden', 'auth', 'Criterion target is outside the authorized project.');
      const resource = this.sessions.store.get<ProjectResource>('design_resource', target.resourceId);
      if (!resource || resource.projectId !== projectId || resource.trashedAt) return { ...target, version: 'unavailable' };
      const live = resource.liveDocument;
      let version = target.version;
      const artifactRef = resource.artifactRef ?? (resource.location && 'upload' in resource.location ? resource.location.upload : undefined);
      if (!live && artifactRef) {
        try {
          const artifact = this.sessions.artifacts.authorize(actor, artifactRef);
          if (artifact.projectId !== projectId || artifact.availability !== 'available' ||
            ![String(artifactRef.version), `artifact:${artifactRef.artifactId}@${artifactRef.version}`].includes(target.version)) version = 'unavailable';
          else version = `artifact:${artifactRef.artifactId}@${artifactRef.version}`;
        } catch { version = 'unavailable'; }
      }
      if (live) {
        try {
          const principalId = actor.kind === 'user' ? actor.principalId : fail(403, 'user_required', 'auth', 'Design verification requires a user.');
          const device = this.sessions.auth.useDevice(principalId, live.deviceId, projectId);
          const observation = this.sessions.devices.observed(live.deviceId).targets;
          const entry = observation.targets.find(value => {
            const address = value.target.kind === 'host_handle' ? value.target.metadata : value.target.kind === 'host_selector' ? value.target : undefined;
            return value.availability === 'Ready' && address && address.hostInstanceId === live.hostInstanceId && address.targetKind === live.targetKind && 'documentId' in address && address.documentId === live.documentId;
          });
          const address = entry?.target.kind === 'host_handle' ? entry.target.metadata : entry?.target.kind === 'host_selector' ? entry.target : undefined;
          version = device.connectionState === 'online' && address?.targetGeneration !== undefined ? `generation:${address.targetGeneration}` : 'unavailable';
        } catch { version = 'unavailable'; }
      }
      let bindingRevision = target.bindingRevision;
      if (target.anchorId) {
        const anchor = this.sessions.store.get<GhAnchorRecord>('design_gh_anchor', target.anchorId);
        bindingRevision = anchor?.projectId === projectId && anchor.resourceId === target.resourceId ? String(anchor.revision) : 'unavailable';
      }
      const { liveDocument: _untrustedIdentity, ...original } = target;
      return { ...original, version, ...(live ? { liveDocument: live } : {}), ...(bindingRevision !== undefined ? { bindingRevision } : {}) };
    }) as DesignCriterion['targets'];
    return { ...criterion, targets };
  }

  private previousEvaluation(criterion: DesignCriterion, basis: DesignBasisSnapshot | DesignBasisReadResult, runs: RunRecord[], evidence: AuthorizedDesignEvidence[]): DesignEvaluation | undefined {
    const definitions = [basis, ...runs.flatMap(run => run.run.frozenInput.designBasis ? [run.run.frozenInput.designBasis] : []),
      ...evidence.flatMap(fact => fact.criterion ? [{ ...basis, criteria: [fact.criterion] }] : [])];
    const historical: DesignEvaluation[] = [];
    for (const snapshot of definitions) {
      if (snapshot.scope.projectId !== basis.scope.projectId || snapshot.scope.directionId !== basis.scope.directionId) continue;
      for (const prior of snapshot.criteria.filter(value => value.criterionId === criterion.criterionId)) {
        const fingerprint = designEvaluationFingerprint(snapshot.scope, prior);
        const facts = evidence.filter(value => value.dependencyFingerprint === fingerprint);
        // A historical claim must have had a consistent evidence set. Never turn
        // each half of a contradictory measurement set into its own past pass.
        const times = facts.map(fact => Date.parse(fact.observedAt)).filter(Number.isFinite);
        if (!times.length) continue;
        const at = new Date(Math.max(...times));
        const result = evaluateDesignCriterion({ scope: snapshot.scope, criterion: prior, evidence: facts, now: at });
        if (result.verdict === 'satisfied' || result.verdict === 'violated') historical.push(result);
      }
    }
    return historical.sort((a, b) => (a.observedAt ?? '').localeCompare(b.observedAt ?? '')).at(-1);
  }

  unmet(record: RunRecord): CompletionUnmet[] {
    const input = record.run.frozenInput;
    if (!input.designBasis || input.designVerification?.mode !== 'delivery') return [];
    const actor: Actor = { kind: 'user', principalId: record.principalId, sessionId: '', csrfToken: '' };
    const projection = this.project(actor, input.designBasis);
    const rows = projection.evaluations.filter(value => value.verdict !== 'satisfied' && projection.criteria.some(criterion => criterion.criterionId === value.criterionId && criterion.importance === 'required'));
    const problems = rows.map(value => ({ id: `design:${value.criterionId}`, kind: 'quality' as const, code: 'design_criteria_unverified',
      message: `${value.criterionId}: ${value.verdict} (${value.reasonCode}).`, next: { tool: 'aimo_execute', hint: `Acquire current authorized evidence for ${value.criterionId}, or report a partial study without claiming verified design delivery.` } }));
    if (!['complete', 'known-none'].includes(projection.coverage)) problems.unshift({ id: 'design:coverage', kind: 'quality', code: 'design_criteria_unverified',
      message: 'Design verification coverage is not defined for this accepted scope.', next: { tool: 'aimo_execute', hint: 'Clarify applicable criteria; an empty list is not verified coverage.' } });
    return problems;
  }
}

const services = new WeakMap<AiMoSessionService['store'], DesignVerificationService>();
export function serviceFor(sessions: AiMoSessionService): DesignVerificationService {
  let service = services.get(sessions.store);
  if (!service) { service = new DesignVerificationService(sessions); services.set(sessions.store, service); }
  return service;
}
