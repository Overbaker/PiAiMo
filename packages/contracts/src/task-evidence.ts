import type { ArtifactRef, HostSelector, TaskEvidenceCursor, TaskEffectEvidence, TaskInlineResult, TaskInvestigationRequest, TaskInvestigationSnapshot, TaskPlanEvidence } from './generated/types.js';
import { canonicalJson, ContractValidationError } from './json.js';

const refKey = (ref: ArtifactRef): string => `${ref.artifactId}:${ref.version}`;
const invalid = (message: string): never => { throw new ContractValidationError(message); };
const bytes = (value: unknown): number => new TextEncoder().encode(canonicalJson(value)).byteLength;
function unique(values: string[], label: string): void {
  if (new Set(values).size !== values.length) invalid(`Duplicate ${label}.`);
}
function references(refs: ArtifactRef[]): Set<string> {
  const keys = refs.map(refKey); unique(keys, 'evidence references'); return new Set(keys);
}

/** Cross-field checks after generated strict shape validation; never grants execution authority. */
export function checkTaskEvidence(name: string, value: unknown): void {
  if (name === 'TaskInvestigationRequest') {
    const request = value as TaskInvestigationRequest;
    unique(request.sections.map(section => section.key), 'investigation section keys');
    for (const section of request.sections) {
      unique(section.selectors?.objectIds ?? [], 'object selectors');
      unique(section.selectors?.layers ?? [], 'layer selectors');
    }
  }
  if (name === 'TaskInvestigationSnapshot') {
    const snapshot = value as TaskInvestigationSnapshot;
    if (snapshot.target.targetKind !== 'Rhino' || snapshot.target.scope !== 'RhinoDocument') invalid('Investigation requires a Rhino document target.');
    if (Date.parse(snapshot.startedAt) > Date.parse(snapshot.observedAt)) invalid('Investigation timestamps are out of order.');
    if (snapshot.freshness === 'current' && (!snapshot.contentVersion || !snapshot.epoch)) invalid('Current evidence requires content and connection observations, not only lifecycle generation.');
    const refs = references(snapshot.evidenceRefs);
    unique(snapshot.sections.map(section => section.key), 'investigation section keys');
    let rows = 0;
    for (const section of snapshot.sections) {
      const c = section.coverage;
      rows += section.rows.length;
      if (c.returned !== section.rows.length) invalid('Investigation returned count disagrees with rows.');
      if (c.matched !== null && c.omitted !== null && c.matched !== c.returned + c.omitted) invalid('Investigation matched/returned/omitted counts disagree.');
      if (c.matched !== null && c.returned > c.matched) invalid('Investigation returns more than matched.');
      if (c.status === 'complete' && (!c.completeWithinQuery || c.matched === null || c.omitted !== 0 || c.missing.length)) invalid('Complete investigation has unresolved coverage.');
      if (c.status !== 'complete' && c.completeWithinQuery) invalid('Partial or unknown investigation cannot claim complete coverage.');
      if ((c.status === 'unknown' || c.status === 'unsupported') && c.returned !== 0) invalid('Unsupported or unknown section cannot claim observed rows.');
      unique(section.rows.map(row => row.objectId), 'section object identities');
      for (const row of section.rows) if (!refs.has(refKey(row.sourceRef))) invalid('Investigation row source is absent from evidence references.');
    }
    if (rows > 64 || bytes(snapshot) > 32768) invalid('Investigation exceeds the bounded summary budget.');
    if (snapshot.continuation && (snapshot.continuation.snapshotId !== snapshot.snapshotId || snapshot.continuation.queryHash !== snapshot.queryHash)) invalid('Continuation does not belong to this investigation.');
  }
  if (name === 'TaskInlineResult') {
    const result = value as TaskInlineResult;
    const refs = references(result.evidenceRefs);
    if (result.status === 'complete' && (result.omittedBytes !== 0 || result.continuation !== null)) invalid('Complete inline result cannot omit content.');
    if (result.status === 'source_output_lost' && (!result.warnings.length || result.continuation !== null)) invalid('Lost source output requires a warning and cannot promise a continuation.');
    if (result.status === 'partial' && !result.evidenceRefs.length && !result.continuation) invalid('Partial output requires retained evidence or continuation.');
    if (result.nativeFile && (result.status !== 'metadata_only' || !refs.has(refKey(result.nativeFile.artifactRef)))) invalid('Native file result requires metadata-only status and an evidence reference.');
    if (result.status === 'metadata_only' && !result.nativeFile) invalid('Metadata-only result requires file metadata.');
    unique(result.imageRefs.map(refKey), 'image references');
    for (const ref of result.imageRefs) if (!refs.has(refKey(ref))) invalid('Image reference is absent from evidence references.');
    if (bytes(result) > 32768) invalid('Inline result exceeds the bounded summary budget.');
  }
  if (name === 'TaskEffectEvidence') {
    const effect = value as TaskEffectEvidence;
    if (effect.basis === 'unresolved' && effect.kind !== 'unknown') invalid('Unresolved effects must remain unknown.');
    if (effect.basis === 'observed_operation' && (!effect.operationName || !effect.operationVersion || !effect.catalogHash)) invalid('Observed effects require exact operation and catalog provenance.');
  }
  if (name === 'TaskPlanEvidence') {
    const plan = value as TaskPlanEvidence;
    references(plan.inputEvidenceRefs);
    if (plan.readiness === 'ready' && plan.missing.length) invalid('Ready step still has missing evidence.');
    if (plan.readiness !== 'ready' && !plan.missing.length) invalid('Unready step requires an explicit evidence gap.');
  }
}

/** Authority is supplied by the service, never read from a model-supplied snapshot. */
export interface TaskEvidenceScope {
  projectId: string;
  targetRef: string;
  authorizeArtifact(ref: ArtifactRef): void;
  current?: { target: HostSelector; epoch: string; contentVersion: string };
}
const targetKey = (target: HostSelector): string => canonicalJson({
  deviceId: target.deviceId, hostInstanceId: target.hostInstanceId,
  targetKind: target.targetKind, scope: target.scope,
  documentId: 'documentId' in target ? target.documentId : null,
  targetGeneration: target.targetGeneration ?? null,
});

/** Call with an assertContract-validated, server-loaded snapshot and a trusted scope. */
export function assertTaskEvidenceScope(snapshot: TaskInvestigationSnapshot, scope: TaskEvidenceScope): void {
  if (snapshot.projectId !== scope.projectId || snapshot.targetRef !== scope.targetRef) invalid('Investigation evidence is outside the authorized project or target.');
  for (const ref of snapshot.evidenceRefs) scope.authorizeArtifact(ref);
  if (scope.current && (snapshot.freshness !== 'current' || targetKey(snapshot.target) !== targetKey(scope.current.target)
      || snapshot.epoch !== scope.current.epoch || snapshot.contentVersion !== scope.current.contentVersion)) invalid('Investigation evidence is stale for the current target observation.');
}

/** Cursor is a lookup receipt, not a bearer authorization or an execution grant. */
export function assertTaskEvidenceCursor(cursor: TaskEvidenceCursor, stored: {
  snapshotId: string; snapshotHash: string; queryHash: string; nextOffset: number; expiresAt: string; now: string;
}): void {
  if (cursor.snapshotId !== stored.snapshotId || cursor.snapshotHash !== stored.snapshotHash || cursor.queryHash !== stored.queryHash
      || cursor.nextOffset !== stored.nextOffset || cursor.expiresAt !== stored.expiresAt) invalid('Investigation cursor does not match the stored continuation.');
  const now = Date.parse(stored.now), expires = Date.parse(stored.expiresAt);
  if (!Number.isFinite(now) || !Number.isFinite(expires) || expires <= now) invalid('Investigation cursor has expired.');
}
