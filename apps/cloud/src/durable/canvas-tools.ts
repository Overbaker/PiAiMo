// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { assertContract, canonicalJson, type ArtifactRef, type InputResponseRequest, type RunReceipt } from '@aimo/contracts';
import type { CoreCanvasPort } from '@aimo/ext-aimo-core';
import type { HostContext } from '@aimo/host-api';
import type { AiMoSessionService } from '../sessions.js';
import type { RunRecord } from '../records.js';
import type { AgentDecisionRequest, AgentAuthor } from '../canvas-agent-actions.js';
import { deliverySummary, parseDeliverySummary, type DeliveryDeclaration } from '../pi.js';
import { BRIEF_ANCHOR_SEED } from '../anchor-seeding.js';
import { readFileSync } from 'node:fs';
import { ANCHOR_MEDIA_TYPE, CONSTRAINT_OUTPUTS, canonicalAnchorJson, constraintAnchor, constraintOutputs, constraintTargetKey, parseAnchorJson, type AnchorPublicationRecord, type AnchorSourceRef, type AnchorV1, type ConstraintInput } from '../anchor-entities.js';
import { approvalModeOf } from '../approval-mode.js';
import { CloudError, digest, fail, now } from '../store.js';
import { CanvasAgentEdits } from '../canvas/agent-edits.js';

export function createDurableCanvasPort(service: AiMoSessionService, hooks: {
  authorize(context: HostContext): void;
  sync(context: HostContext): Promise<void>;
  answer(context: HostContext, request: InputResponseRequest, author: AgentAuthor): Promise<RunReceipt>;
  canvasEditCheck?(context: HostContext, identity: { taskId: string; callId: string }, current: unknown): void;
}): CoreCanvasPort {
  const pending = new Map<string, { hash: string; work: Promise<unknown> }>();
  const edits = new CanvasAgentEdits(service);
  return { async invoke(context, identity, operation, args) {
    try {
      hooks.authorize(context);
      const runId = service.store.require<string>('durable_task_run', identity.taskId);
      const record = service.store.require<RunRecord>('run', runId);
      if (!record.durable || record.principalId !== context.principalId || record.projectId !== context.projectId || record.run.conversationId !== context.conversationId || context.signal?.aborted || record.run.cancelSummary.requested) fail(403, 'canvas_scope_forbidden', 'auth', 'Canvas tools require the bound authorized Durable run.');
      const actor = { kind: 'user' as const, principalId: record.principalId, sessionId: '', csrfToken: '' };
      const author = { kind: 'agent' as const, runId, toolCallId: identity.callId, at: now() };
      if (operation === 'declare_delivery') {
        const old = service.store.get<DeliveryDeclaration>('run_delivery_declaration', runId) ?? {};
        const declaration = parseDeliverySummary(deliverySummary('', { ...old, ...args } as DeliveryDeclaration)).declaration;
        service.store.transaction(() => { service.store.put('run_delivery_declaration', runId, declaration); service.projectDelivery(runId, declaration); });
        return { ok: true, value: { accepted: true, ...declaration } };
      }
      if (operation === 'prepare_delivery') {
        const previous = service.store.get<DeliveryDeclaration>('run_delivery_declaration', runId) ?? {};
        const summary = String(args.summary), declared = parseDeliverySummary(summary);
        const declaration = { ...previous, ...declared.declaration, ...(args.deliverable !== undefined ? { deliverable: args.deliverable as 'text' | 'cards' } : {}), ...(args.expected !== undefined ? { expected: args.expected as number } : {}) };
        const result = deliverySummary(summary, declaration);
        if (declaration.deliverable === 'text' && !declared.text.trim()) fail(400, 'text_delivery_required', 'validation', 'A text deliverable requires the full requested text.');
        return { ok: true, value: result };
      }
      if (operation === 'annotate') return { ok: true, value: service.canvasActions.annotate(record, identity.callId, args) };
      if (operation === 'confirm_anchor') return service.store.transaction(() => {
        const value = service.canvasActions.confirmAnchor(record, identity.callId, assertContract<ArtifactRef>('ArtifactRef', args.artifactRef)) as { status: string; artifactRef?: ArtifactRef };
        if (value.status === 'applied' && value.artifactRef) {
          const artifact = service.artifacts.get(value.artifactRef);
          service.store.put('cloud_visual_publication', `${artifact.artifactId}:${artifact.version}`, { runId, conversationId: record.run.conversationId, principalId: record.principalId, projectId: record.projectId, toolCallId: identity.callId, sha256: artifact.contentHash, size: artifact.size });
        }
        return { ok: true as const, value };
      });
      const storageKey = canonicalJson([runId, identity.callId]), hash = digest({ operation, args });
      const previous = service.store.get<{ hash: string; value: unknown }>('durable_canvas_call', storageKey);
      if (previous) { if (previous.hash !== hash) fail(409, 'canvas_tool_replay_conflict', 'conflict', 'Tool call identity was reused.'); return { ok: true, value: previous.value }; }
      const inflight = pending.get(storageKey);
      if (inflight) { if (inflight.hash !== hash) fail(409, 'canvas_tool_replay_conflict', 'conflict', 'Tool call identity was reused.'); return { ok: true, value: await inflight.work }; }
      const work = (async () => {
        if (operation === 'canvas_edit') return service.store.transaction(() => {
          hooks.canvasEditCheck?.(context, identity, edits.list(record));
          const value = edits.invoke(record, identity.callId, args);
          service.store.put('durable_canvas_call', storageKey, { hash, value }); return value;
        });
        if (operation === 'set_constraint') return setConstraint(service, record, args, author, identity.callId, storageKey, hash);
        if (operation === 'create_visual') {
          if (typeof args.name !== 'string' || typeof args.content !== 'string' || !['html', 'svg', 'mermaid', 'anchor'].includes(String(args.format))) fail(400, 'visual_invalid', 'validation', 'Supply a name, supported format and text content.');
          if (record.run.frozenInput.intent.startsWith(BRIEF_ANCHOR_SEED)) {
            const anchor = args.format === 'anchor' ? parseAnchorJson(args.content) as AnchorV1 : undefined;
            if (!anchor?.anchorId?.startsWith('brief:') || anchor.state?.status !== 'unverified') fail(400, 'brief_anchor_draft_required', 'validation', 'Brief anchors must be unverified drafts.');
          }
          return service.store.transaction(() => {
            const artifactRef = service.artifacts.createVisual(record.projectId, runId, args.name as string, args.format as 'html' | 'svg' | 'mermaid' | 'anchor', args.content as string, author);
            const artifact = service.artifacts.get(artifactRef);
            service.store.put('cloud_visual_publication', `${artifact.artifactId}:${artifact.version}`, { runId, conversationId: record.run.conversationId, principalId: record.principalId, projectId: record.projectId, toolCallId: identity.callId, sha256: artifact.contentHash, size: artifact.size });
            const value = { artifactRef, name: artifact.name, mediaType: artifact.mediaType, evidence: { sha256: artifact.contentHash, size: artifact.size } };
            service.store.put('durable_canvas_call', storageKey, { hash, value }); return value;
          });
        }
        const input = args as unknown as AgentDecisionRequest;
        const target = service.getRun(actor, input.runId ?? runId);
        if (target.projectId !== record.projectId || target.principalId !== record.principalId) fail(403, 'decision_scope_forbidden', 'auth', 'Decision belongs to another project or principal.');
        const targetContext = { ...context, conversationId: target.run.conversationId };
        await hooks.sync(targetContext); hooks.authorize(targetContext);
        const fresh = service.getRun(actor, target.run.runId);
        if (input.action === 'list' || approvalModeOf(record.run.frozenInput) === 'ask') return service.canvasActions.decide(record, identity.callId, input);
        const request = assertContract<InputResponseRequest>('InputResponseRequest', { inputRequestId: input.actionId, inputRevision: input.expectedRevision, answers: input.answers, clientRequestId: `agent:${digest([runId, identity.callId]).slice(-32)}` });
        const question = service.canvasActions.input(fresh, input.actionId);
        if (!question || question.status !== 'open' || question.inputRevision !== input.expectedRevision) fail(409, 'task_action_stale', 'conflict', 'Decision changed before answering.');
        service.canvasActions.validateAnswers(question, request.answers);
        const receipt = await hooks.answer(targetContext, request, author);
        return { status: 'applied', kind: 'decide', receipt, author };
      })().then(value => { service.store.put('durable_canvas_call', storageKey, { hash, value }); return value; });
      pending.set(storageKey, { hash, work });
      try { return { ok: true, value: await work }; } finally { pending.delete(storageKey); }
    } catch (error) {
      if (error instanceof CloudError && error.error.code === 'canvas_fast_stale') return { ok: false, error: { code: 'identity_conflict', message: error.message } };
      return { ok: false, error: { code: error instanceof CloudError && error.status === 403 ? 'unauthorized' : 'schema_invalid', message: error instanceof Error ? error.message : String(error) } };
    }
  } };
}

/** Current heads of the project's published anchors; a chain that ever carried a person is human-owned. */
function anchorHeads(service: AiMoSessionService, projectId: string): Array<{ ref: ArtifactRef; anchor: AnchorV1; human: boolean }> {
  const entries = service.artifacts.list(projectId).filter(artifact => artifact.mediaType === ANCHOR_MEDIA_TYPE && artifact.availability === 'available').flatMap(artifact => {
    const publication = service.store.get<AnchorPublicationRecord>('anchor_publication', canonicalJson([projectId, artifact.artifactId]));
    if (!publication || publication.version !== artifact.version) return [];
    try {
      const ref = { artifactId: artifact.artifactId, version: artifact.version };
      return [{ ref, publication, createdAt: artifact.createdAt, anchor: parseAnchorJson(readFileSync(service.artifacts.path(ref), 'utf8')) as AnchorV1 }];
    } catch { return []; }
  });
  const parents = new Set(entries.flatMap(entry => entry.publication.parentAnchorRef ? [canonicalJson(entry.publication.parentAnchorRef)] : []));
  const byId = new Map<string, typeof entries>();
  for (const entry of entries) byId.set(entry.anchor.anchorId, [...byId.get(entry.anchor.anchorId) ?? [], entry]);
  return [...byId.values()].flatMap(group => {
    const head = group.filter(entry => !parents.has(canonicalJson(entry.ref))).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).at(-1);
    return head ? [{ ref: head.ref, anchor: head.anchor, human: group.some(entry => entry.publication.authorsKind.includes('human')) }] : [];
  });
}

/** The requirement a constraint cites: the run's intent (as a server-made artifact) or an exact artifact / resource. */
function constraintSource(service: AiMoSessionService, record: RunRecord, raw: unknown): AnchorSourceRef {
  if (raw === 'intent') {
    const runId = record.run.runId, key = 'run_intent_requirements';
    let ref = service.store.get<ArtifactRef>(key, runId);
    if (!ref) {
      ref = service.artifacts.createManaged(record.projectId, runId, 'intent-requirements.json', canonicalJson({ intent: record.run.frozenInput.intent }), 'json', 'application/json');
      service.store.put(key, runId, ref);
    }
    return { kind: 'artifact', artifactRef: ref, locator: '/intent' };
  }
  const value = raw as { kind?: string; artifactRef?: ArtifactRef; resourceRef?: { resourceId: string; contentVersion: string }; locator?: string } | undefined;
  if (value?.resourceRef) return { kind: 'resource', resourceRef: value.resourceRef, ...(value.locator ? { locator: value.locator } : {}) };
  if (value?.artifactRef) return { kind: 'artifact', artifactRef: assertContract<ArtifactRef>('ArtifactRef', value.artifactRef), ...(value.locator ? { locator: value.locator } : {}) };
  return fail(400, 'constraint_source_required', 'validation', 'constraint_source_required: cite the requirement with source "intent" for the user\'s words, or an exact artifactRef with a locator.');
}

/**
 * Which constraint on one target the agent may answer with or extend. Several can exist (a person may publish one under a
 * fresh anchorId); authority is decided over all of them, never by the first match: any person-owned constraint whose
 * requirement differs refuses, a matching person-owned one wins, then a matching agent one, then the agent's own
 * deterministic identity, then any other agent head.
 */
function constraintOnTarget<T extends { ref: ArtifactRef; anchor: AnchorV1; human: boolean }>(heads: T[], matches: (head: T) => boolean, projectId: string, targetKey: string): T | undefined {
  const human = heads.filter(head => head.human);
  if (human.some(head => !matches(head))) fail(409, 'constraint_owned_by_human', 'conflict', 'constraint_owned_by_human: a person set this requirement. Confirm it with aimo_confirm_anchor or ask the person; do not register a different value.');
  if (human.length) return human[0];
  const own = 'constraint:' + digest({ projectId, targetKey }).slice(7, 39);
  return heads.find(matches) ?? heads.find(head => head.anchor.anchorId === own) ?? heads.at(-1);
}

/**
 * `aimo_set_constraint` (constraint-authoring D3): a thin wrapper over the anchor publication. One constraint per
 * (kind, target, intent text): the same requirement returns the existing one; a person's requirement is never overwritten.
 */
function setConstraint(service: AiMoSessionService, record: RunRecord, args: Record<string, unknown>, author: { kind: 'agent'; runId: string; toolCallId: string; at: string }, callId: string, storageKey: string, hash: string): unknown {
  if (record.run.frozenInput.intent.startsWith(BRIEF_ANCHOR_SEED)) fail(400, 'brief_anchor_draft_required', 'validation', 'brief_anchor_draft_required: brief drafting uses aimo_create_visual(format=anchor) with the given anchorId.');
  const input: ConstraintInput = { name: String(args.name ?? ''), kind: args.kind as ConstraintInput['kind'], target: args.target as ConstraintInput['target'], constraint: (args.constraint ?? null) as ConstraintInput['constraint'], ...(args.observed ? { observed: args.observed as NonNullable<ConstraintInput['observed']> } : {}) };
  const runId = record.run.runId, targetKey = constraintTargetKey(input.kind, input.target, input.constraint && 'text' in input.constraint ? input.constraint.text : undefined);
  const requirement = (constraint: AnchorV1['constraint']) => canonicalAnchorJson(constraint ? ('text' in constraint ? { text: constraint.text } : { operator: constraint.operator, value: constraint.value, unit: constraint.unit }) : null);
  const wanted = requirement(input.constraint as AnchorV1['constraint']);
  const existing = constraintOnTarget(anchorHeads(service, record.projectId).filter(head => constraintTargetKey(head.anchor.kind, head.anchor.target, head.anchor.constraint && 'text' in head.anchor.constraint ? head.anchor.constraint.text : undefined) === targetKey), head => requirement(head.anchor.constraint) === wanted, record.projectId, targetKey);
  const same = existing && requirement(existing.anchor.constraint) === wanted;
  return service.store.transaction(() => {
    let content: AnchorV1;
    if (existing && same) {
      if (!input.observed) {
        const value = { status: 'existing', artifactRef: existing.ref, anchorId: existing.anchor.anchorId };
        service.store.put('durable_canvas_call', storageKey, { hash, value }); return value;
      }
      // An observation of the same requirement: a new version that keeps the definition exactly.
      content = { ...constraintAnchor({ ...input, constraint: null }, null, { anchorId: existing.anchor.anchorId, author, parentAnchorRef: existing.ref, observedAt: now() }), target: existing.anchor.target, title: existing.anchor.title, constraint: existing.anchor.constraint, assetRefs: existing.anchor.assetRefs };
    } else {
      const source = input.constraint === null && !args.source ? null : constraintSource(service, record, args.source);
      content = constraintAnchor(input, source, { anchorId: existing?.anchor.anchorId ?? 'constraint:' + digest({ projectId: record.projectId, targetKey }).slice(7, 39), author, parentAnchorRef: existing?.ref ?? null, observedAt: now() });
    }
    const artifactRef = service.artifacts.createAnchor(record.projectId, content.title, canonicalAnchorJson(content), author);
    const artifact = service.artifacts.get(artifactRef);
    service.store.put('cloud_visual_publication', `${artifact.artifactId}:${artifact.version}`, { runId, conversationId: record.run.conversationId, principalId: record.principalId, projectId: record.projectId, toolCallId: callId, sha256: artifact.contentHash, size: artifact.size });
    service.store.put(CONSTRAINT_OUTPUTS, runId, [...constraintOutputs(service.store, runId), artifactRef]);
    const value = { status: 'applied', artifactRef, anchorId: content.anchorId, evidence: { sha256: artifact.contentHash, size: artifact.size } };
    service.store.put('durable_canvas_call', storageKey, { hash, value }); return value;
  });
}
