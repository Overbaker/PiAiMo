// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { assertContract, parseJson } from '@aimo/contracts';
import type { DesignLiveDocumentIdentity, ExecutionResult, GhAnchorRecord, GhAnchorWrite } from '@aimo/contracts';
import type { Actor } from '../auth.js';
import type { Artifacts } from '../artifacts.js';
import type { ExecutionRecord, RunRecord } from '../records.js';
import { Store, fail, now } from '../store.js';
import { digestId } from './intent-links.js';

/** Host operations whose confirmed results write anchor records (host-integration 1.1). */
export const GH_ANCHOR_OPERATIONS = { set: 'gh_anchor_set', resolve: 'gh_anchor_resolve', rebind: 'gh_anchor_rebind', version: '1.0.0' } as const;

const RECORDS = 'design_gh_anchor', CONSUMED = 'design_gh_anchor_execution';
const MAX_RESULT_BYTES = 524_288;
const uuid = (value: unknown): string => assertContract<string>('Uuid', value).toLowerCase();

/** Host facts carried by a gh_anchor_set / gh_anchor_rebind result payload (PascalCase, as the host serializes it). */
export interface GhAnchorHostWrite {
  accepted: boolean; reason: string; name: string; documentId: string; currentGeneration: number; fromInstanceGuid?: string;
  anchor?: { instanceGuid: string; componentGuid: string; nickname: string; wireSignature: string };
}

/** The host serializes PascalCase; a camelCase relay of the same payload is read identically. */
const pick = (value: Record<string, unknown>, key: string): unknown => value[key] ?? value[key[0]!.toLowerCase() + key.slice(1)];

export function parseHostWrite(input: Record<string, unknown>): GhAnchorHostWrite {
  const body = Object.fromEntries(['Accepted', 'Reason', 'Name', 'DocumentId', 'CurrentGeneration', 'FromInstanceGuid', 'Anchor'].map(key => [key, pick(input, key)]));
  const text = (value: unknown, field: string, max = 256): string => {
    if (typeof value !== 'string' || value.length > max) fail(409, 'anchor_result_invalid', 'execution', `Anchor result field ${field} is invalid.`);
    return value as string;
  };
  const generation = body.CurrentGeneration;
  if (typeof body.Accepted !== 'boolean' || !Number.isSafeInteger(generation) || Number(generation) < 1) fail(409, 'anchor_result_invalid', 'execution', 'Anchor result lacks acceptance or generation.');
  const raw = body.Anchor as Record<string, unknown> | null | undefined;
  const anchor = raw && typeof raw === 'object' ? {
    instanceGuid: uuid(pick(raw, 'InstanceGuid')), componentGuid: uuid(pick(raw, 'ComponentGuid')), nickname: text(pick(raw, 'Nickname'), 'Nickname'),
    wireSignature: /^sha256:[0-9a-f]{64}$/.test(String(pick(raw, 'WireSignature'))) ? String(pick(raw, 'WireSignature')) : fail(409, 'anchor_result_invalid', 'execution', 'Anchor wire signature is invalid.'),
  } : undefined;
  if (body.Accepted === true && !anchor) fail(409, 'anchor_result_invalid', 'execution', 'An accepted anchor result must carry the anchored facts.');
  const from = body.FromInstanceGuid;
  return {
    accepted: body.Accepted === true, reason: text(body.Reason ?? '', 'Reason', 64), name: text(body.Name, 'Name', 160), documentId: uuid(body.DocumentId),
    currentGeneration: Number(generation), ...(typeof from === 'string' && from !== '00000000-0000-0000-0000-000000000000' ? { fromInstanceGuid: uuid(from) } : {}),
    ...(anchor ? { anchor } : {}),
  };
}

/**
 * Pure compare-and-swap of one anchor write (design D5, invariants A3/A5). Returns the next record or throws a typed
 * conflict; nothing is written here. `existing` is the stored record for the same (document, name) identity.
 */
export function nextAnchorRecord(kind: 'set' | 'rebind', existing: GhAnchorRecord | undefined, expectedRevision: number, identity: { anchorId: string; projectId: string; resourceId: string; liveDocument: DesignLiveDocumentIdentity }, host: GhAnchorHostWrite, executionId: string, updatedAt: string): GhAnchorRecord {
  if (!host.accepted) {
    if (host.reason === 'generation_mismatch') fail(409, 'anchor_generation_stale', 'conflict', `The document is at generation ${host.currentGeneration}; observe it again before writing the anchor.`, { sourceLayer: 'host', sourceCode: 'generation_mismatch' });
    fail(409, 'anchor_host_refused', 'conflict', `The host refused the anchor write (${host.reason || 'unspecified'}).`);
  }
  const anchor = host.anchor!;
  if (kind === 'set') {
    if ((existing?.revision ?? 0) !== expectedRevision) fail(409, 'anchor_revision_stale', 'conflict', 'The anchor changed since it was read.', { currentRevision: existing?.revision ?? 0 });
  } else {
    if (!existing) fail(404, 'anchor_not_found', 'validation', 'There is no anchor with this name on this document.');
    if (existing.revision !== expectedRevision || host.fromInstanceGuid !== existing.instanceGuid) fail(409, 'anchor_revision_stale', 'conflict', 'The anchor changed since it was resolved.', { currentRevision: existing.revision });
    // The host checked the candidate against the parameters it was given; the record is the authority.
    if (anchor.componentGuid !== existing.componentGuid || anchor.nickname !== existing.nickname) fail(409, 'anchor_not_a_candidate', 'conflict', 'A rebind target must have the recorded component type and nickname.');
  }
  return {
    ...identity, name: host.name, instanceGuid: anchor.instanceGuid, componentGuid: anchor.componentGuid, nickname: anchor.nickname,
    wireSignature: anchor.wireSignature, revision: (existing?.revision ?? 0) + 1, documentGeneration: host.currentGeneration,
    sourceExecutionId: executionId, updatedAt,
  };
}

/** Parameters for a read-only `gh_anchor_resolve` of a stored record. */
export function resolveParameters(record: GhAnchorRecord): Record<string, string> {
  return { Name: record.name, InstanceGuid: record.instanceGuid, ComponentGuid: record.componentGuid, Nickname: record.nickname, WireSignature: record.wireSignature };
}

/** Parameters for `gh_anchor_rebind` of a stored record to a user-confirmed candidate at an observed generation. */
export function rebindParameters(record: GhAnchorRecord, toInstanceGuid: string, documentGeneration: number): Record<string, string | number> {
  return { Name: record.name, FromInstanceGuid: record.instanceGuid, ToInstanceGuid: uuid(toInstanceGuid), ComponentGuid: record.componentGuid, Nickname: record.nickname, DocumentGeneration: documentGeneration };
}

/**
 * Anchor records of the project resource graph (host-integration 1.2). A record is only ever written from one completed,
 * host-confirmed `gh_anchor_set` / `gh_anchor_rebind` execution of the same project, applied once, with a revision
 * compare-and-swap inside one store transaction; stale revisions, stale generations and replays change nothing.
 */
export class GhAnchors {
  constructor(private readonly store: Store, private readonly authorize: (actor: Actor, projectId: string) => void, private readonly artifacts: Artifacts) {}

  list(actor: Actor, projectId: string): GhAnchorRecord[] {
    this.user(actor, projectId);
    return this.store.byProject<GhAnchorRecord>(RECORDS, projectId)
      .sort((a, b) => a.liveDocument.documentId.localeCompare(b.liveDocument.documentId) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      .map(value => structuredClone(value));
  }

  record(actor: Actor, projectId: string, request: GhAnchorWrite): GhAnchorRecord { return this.apply(actor, projectId, request, 'set'); }

  rebind(actor: Actor, projectId: string, request: GhAnchorWrite): GhAnchorRecord { return this.apply(actor, projectId, request, 'rebind'); }

  private user(actor: Actor, projectId: string): void {
    if (actor.kind !== 'user') fail(403, 'resource_user_required', 'auth', 'A user project session is required.');
    this.authorize(actor, projectId);
  }

  private apply(actor: Actor, projectId: string, request: GhAnchorWrite, kind: 'set' | 'rebind'): GhAnchorRecord {
    assertContract('GhAnchorWrite', request);
    this.user(actor, projectId);
    const { host, liveDocument } = this.confirmed(actor, projectId, request.executionId, kind === 'set' ? GH_ANCHOR_OPERATIONS.set : GH_ANCHOR_OPERATIONS.rebind);
    const anchorId = digestId('gh-anchor:', projectId, liveDocument.deviceId, liveDocument.hostInstanceId, liveDocument.documentId, host.name);
    const resourceId = digestId('live:', projectId, liveDocument.deviceId, liveDocument.hostInstanceId, liveDocument.targetKind, liveDocument.documentId);
    return this.store.transaction(() => {
      if (this.store.get(CONSUMED, request.executionId)) fail(409, 'anchor_execution_consumed', 'conflict', 'This execution has already been applied to an anchor.');
      const existing = this.store.get<GhAnchorRecord>(RECORDS, anchorId);
      const next = assertContract<GhAnchorRecord>('GhAnchorRecord', nextAnchorRecord(kind, existing, request.expectedRevision, { anchorId, projectId, resourceId, liveDocument }, host, request.executionId, now()));
      this.store.admit();
      this.store.put(RECORDS, anchorId, next);
      this.store.put(CONSUMED, request.executionId, { projectId, anchorId, revision: next.revision });
      return structuredClone(next);
    });
  }

  /** The completed execution, its GH document target and the host's typed anchor result — or a typed refusal. */
  private confirmed(actor: Actor, projectId: string, executionId: string, operation: string): { host: GhAnchorHostWrite; liveDocument: DesignLiveDocumentIdentity } {
    const row = this.store.get<ExecutionRecord>('execution', executionId);
    if (!row || row.submit.projectId !== projectId || row.submit.executionId !== executionId) fail(404, 'anchor_execution_not_found', 'validation', 'No execution with this identity exists in the project.');
    const run = this.store.get<RunRecord>('run', row.submit.runId);
    if (!run || run.projectId !== projectId) fail(403, 'resource_forbidden', 'auth', 'Execution does not belong to the authorized project.');
    const call = row.submit.operationOrCode;
    if (call.kind !== 'operation' || call.name !== operation || call.version !== GH_ANCHOR_OPERATIONS.version) fail(409, 'anchor_execution_invalid', 'validation', `Expected a ${operation}@${GH_ANCHOR_OPERATIONS.version} execution.`);
    const target = row.submit.target, metadata = target.kind === 'host_handle' ? target.metadata : target.kind === 'host_selector' ? target : undefined;
    if (!metadata || metadata.targetKind !== 'Grasshopper' || metadata.scope !== 'GhDocument' || !('documentId' in metadata)) fail(409, 'anchor_execution_invalid', 'validation', 'Anchor executions target one Grasshopper document.');
    const result = row.result as ExecutionResult | undefined;
    if (!row.sent || !result || result.snapshot.outcome !== 'succeeded' || result.snapshot.resultCompleteness !== 'complete' || !['router_response', 'router_query'].includes(result.sourceEvidence)
      || result.report?.success !== true || result.report.status !== 'succeeded') fail(409, 'anchor_execution_unconfirmed', 'execution', 'Anchor records need an authoritative, complete host success receipt.');
    const ref = result.report.dataArtifactRef;
    if (!ref) fail(409, 'anchor_result_missing', 'execution', 'The host receipt carries no typed anchor result.');
    const artifact = this.artifacts.authorize(actor, ref);
    if (artifact.projectId !== projectId || artifact.sourceExecutionId !== executionId || artifact.size > MAX_RESULT_BYTES) fail(409, 'anchor_result_invalid', 'execution', 'The typed anchor result is not bound to this execution.');
    const host = parseHostWrite(parseJson<Record<string, unknown>>(readFileSync(this.artifacts.path(ref), 'utf8')));
    if (host.documentId !== metadata.documentId.toLowerCase()) fail(409, 'anchor_result_invalid', 'execution', 'The anchor result names another document than the admitted target.');
    return { host, liveDocument: { deviceId: target.deviceId, hostInstanceId: metadata.hostInstanceId, targetKind: 'Grasshopper', documentId: metadata.documentId } };
  }
}
