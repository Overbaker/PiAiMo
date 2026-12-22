// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { assertContract, parseJson } from '@aimo/contracts';
import type { Artifact, ArtifactRef, DesignModuleVersionRef, DesignNativeModuleBinding, DesignNativeModuleOrigin, DesignNativeModuleRebind, ExecutionResult, ExecutionSnapshot, ExecutionSubmit, InputBinding, OperationCall, TargetAddress } from '@aimo/contracts';
import type { Actor } from '../auth.js';
import type { Artifacts } from '../artifacts.js';
import type { ExecutionRecord, RunRecord } from '../records.js';
import { Store, bytesHash, digest, fail, now } from '../store.js';
import { targetIdentity } from '../working-set.js';
import type { DesignModules } from './modules.js';
import type { NativeModuleReturns } from './native-module-returns.js';
import { verifyGhSnapshot } from './gh-snapshot-proof.js';
import { ghDefinitionFacts } from './gh-interface.js';
import type { GhDefinitionFacts } from './gh-archive-reader.js';
import { recordKey } from './inputs.js';

/** Host operation registered by AiMo.Grasshopper GhExactDefinitionOperations (Host scope, Mutating). */
export const GH_EXACT_OPEN = { name: 'gh_open_exact_definition', version: '1.0.0', scope: 'Host', pointer: '/Path' } as const;

/** Optional native UI focus. GH 7.38/8.0 `GH_Canvas.Document` schedules a solution (NATIVE-HANDOFF.md). */
export interface NativeFocusCapability { capability: 'focus_native_ui'; available: false; reason: 'gh_canvas_focus_schedules_solution' }
export const nativeFocus = (): NativeFocusCapability => ({ capability: 'focus_native_ui', available: false, reason: 'gh_canvas_focus_schedules_solution' });

/** An exact, controlled open request for the existing ExecutionSubmit path; not a dispatch and not a UI focus. */
export interface NativeOpenPlan {
  moduleRef: DesignModuleVersionRef;
  entry: { path: string; artifactRef: ArtifactRef; contentHash: string; byteLength: number; format: 'gh' | 'ghx' };
  call: OperationCall;
  inputBindings: InputBinding[];
  target: { targetKind: 'Grasshopper'; scope: 'Host' };
  /** Declared truthfully: a document joins the GH session and plugin/component constructors run. */
  effects: { mutability: 'mutating'; declared: string[]; excluded: string[] };
  focus: NativeFocusCapability;
}

export interface NativeBinding {
  moduleRef: DesignModuleVersionRef; projectId: string; principalId: string; clientRequestId: string; requestHash: string;
  openExecutionId: string; snapshotExecutionId: string; snapshotRef: ArtifactRef;
  sourceTarget: TargetAddress; generation: number; documentId: string; contentFingerprint: string; boundAt: string;
}
export type NativeRebindRequest = DesignNativeModuleRebind;

const same = (a: ArtifactRef, b: ArtifactRef): boolean => a.artifactId === b.artifactId && a.version === b.version;
const metadataOf = (target: TargetAddress) => target.kind === 'host_handle' ? target.metadata : target.kind === 'host_selector' ? target : undefined;

/**
 * Semantic content of a definition that must survive GH's own read/serialize round trip unchanged:
 * object count, slider identities/ranges/values, socket identities/wiring and persisted tree shapes.
 * Library rows are excluded: GH rewrites them from the currently loaded plugins when serializing.
 */
export function ghContentFingerprint(facts: GhDefinitionFacts): string {
  const order = <T>(values: T[], key: (value: T) => string): T[] => [...values].sort((a, b) => key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0);
  return digest({
    objectCount: facts.objectCount,
    parameters: order(facts.parameters, value => value.id).map(value => [value.id, value.name, value.nickname, value.minimum, value.maximum, value.value]),
    ports: order(facts.ports, value => value.id).map(value => [value.id, value.objectId, value.direction, value.name, value.nickname, value.sources]),
    trees: order(facts.trees, value => value.ownerId).map(tree => [tree.ownerId, tree.branches.map(branch => [branch.path, branch.items.map(item => item.fields.map(field => [field.name, field.type]))])]),
  });
}

function entryOf(modules: DesignModules, actor: Actor, ref: DesignModuleVersionRef, artifacts: Artifacts): { projectId: string; path: string; artifactRef: ArtifactRef; artifact: Artifact; bytes: Buffer } {
  const version = modules.verifySources(actor, ref), manifest = version.manifest;
  if (manifest.kind !== 'gh_definition') fail(409, 'native_open_adapter_unavailable', 'capability', 'Only GH definition modules have a controlled native open.');
  const entry = manifest.files.find(file => file.path === manifest.entry)!;
  const artifact = artifacts.authorize(actor, entry.artifactRef), bytes = readFileSync(artifacts.path(entry.artifactRef));
  if (bytes.length !== artifact.size || bytesHash(bytes) !== artifact.contentHash) fail(409, 'module_source_changed', 'conflict', 'Module source no longer matches its immutable artifact.');
  return { projectId: version.projectId, path: entry.path, artifactRef: entry.artifactRef, artifact, bytes };
}

/** Verifies one completed gh_open_exact_definition execution opened exactly the pinned entry bytes. */
export function verifyNativeOpen(store: Store, artifacts: Artifacts, actor: Actor, projectId: string, executionId: string, entry: { path: string; artifactRef: ArtifactRef; artifact: Artifact }) {
  const row = store.get<ExecutionRecord>('execution', executionId);
  if (!row) fail(404, 'native_open_execution_missing', 'execution', 'The native open execution does not exist.');
  const submit = assertContract<ExecutionSubmit>('ExecutionSubmit', row.submit);
  const snapshot = assertContract<ExecutionSnapshot>('ExecutionSnapshot', row.snapshot);
  if (!row.result) fail(409, 'native_open_unconfirmed', 'execution', 'The native open has no authoritative completion receipt.');
  const result = assertContract<ExecutionResult>('ExecutionResult', row.result);
  const run = store.require<RunRecord>('run', submit.runId);
  if (!row.sent || submit.executionId !== executionId || submit.projectId !== projectId || run.projectId !== projectId || run.run.runId !== submit.runId)
    fail(409, 'native_open_execution_invalid', 'execution', 'Open execution identity does not match its project and run.');
  for (const value of [snapshot, result.snapshot]) {
    if (value.executionId !== executionId || value.dispatchState !== 'terminal' || value.outcome !== 'succeeded' || value.resultCompleteness !== 'complete' || value.transferClosed)
      fail(409, 'native_open_unconfirmed', 'execution', 'The native open did not complete successfully.');
  }
  if (!snapshot.routerRunId || snapshot.routerRunId !== result.snapshot.routerRunId || !['router_response', 'router_query'].includes(result.sourceEvidence) || result.report?.success !== true || result.report.status !== 'succeeded')
    fail(409, 'native_open_unconfirmed', 'execution', 'The native open requires an authoritative host success receipt.');
  const target = submit.target, metadata = metadataOf(target), call = submit.operationOrCode;
  if (result.report.target && targetIdentity(result.report.target) !== targetIdentity(target)) fail(409, 'native_open_receipt_invalid', 'execution', 'Host report and admitted target disagree.');
  if (!metadata || metadata.targetKind !== 'Grasshopper' || metadata.scope !== GH_EXACT_OPEN.scope || call.kind !== 'operation' || call.name !== GH_EXACT_OPEN.name || call.version !== GH_EXACT_OPEN.version
    || call.parameters.ExpectedContentHash !== entry.artifact.contentHash || call.parameters.ExpectedByteLength !== entry.artifact.size)
    fail(409, 'native_open_operation_invalid', 'execution', 'Expected an exact, hash-pinned native definition open.');
  const binding = submit.inputBindings;
  if (binding.length !== 1 || binding[0]!.slot.kind !== 'parameter' || binding[0]!.slot.pointer !== GH_EXACT_OPEN.pointer || binding[0]!.slot.stepIndex !== undefined || !same(binding[0]!.artifactRef, entry.artifactRef))
    fail(409, 'native_open_input_invalid', 'execution', 'The open must bind exactly the pinned module entry artifact.');
  const dataRef = result.report.dataArtifactRef;
  if (!dataRef || !snapshot.artifactRefs.some(value => same(value, dataRef)) || !result.snapshot.artifactRefs.some(value => same(value, dataRef)))
    fail(409, 'native_open_receipt_missing', 'execution', 'Native open metadata is missing from the completed delivery.');
  const data = artifacts.authorize(actor, dataRef);
  if (data.projectId !== projectId || data.sourceExecutionId !== executionId || data.sourceRunId !== submit.runId || data.availability !== 'available' || data.mediaType !== 'application/json' || data.size > 524288)
    fail(409, 'native_open_receipt_invalid', 'execution', 'Native open metadata is not bound to this execution.');
  const text = readFileSync(artifacts.path(dataRef));
  if (text.length !== data.size || bytesHash(text) !== data.contentHash) fail(409, 'native_open_receipt_invalid', 'conflict', 'Native open metadata bytes differ from their immutable record.');
  let body: Record<string, unknown>;
  try { const parsed = parseJson<unknown>(text.toString('utf8'), { maxBytes: 524288, maxStringLength: 262144 }); if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error('object'); body = parsed as Record<string, unknown>; }
  catch { fail(409, 'native_open_receipt_invalid', 'execution', 'Native open metadata is not a valid JSON object.'); }
  const field = (name: string): unknown => {
    const lower = name[0]!.toLowerCase() + name.slice(1);
    if (body[name] !== undefined && body[lower] !== undefined && body[name] !== body[lower]) fail(409, 'native_open_receipt_invalid', 'execution', 'Native open metadata contains contradictory fields.');
    return body[name] ?? body[lower];
  };
  let documentId: string;
  try { documentId = assertContract<string>('Uuid', field('DocumentId')).toLowerCase(); }
  catch { fail(409, 'native_open_receipt_invalid', 'execution', 'Native open metadata has no valid document identity.'); }
  const format = /\.ghx$/i.test(entry.path) ? 'ghx' : 'gh';
  if (field('ContentHash') !== entry.artifact.contentHash || field('ByteLength') !== entry.artifact.size || field('Format') !== format || !Number.isSafeInteger(field('ObjectCount')))
    fail(409, 'native_open_receipt_invalid', 'execution', 'The host opened bytes other than the pinned module version.');
  // The declared effects exclude solving and saving; a receipt contradicting that is not an exact open.
  if (field('Enabled') !== false || field('Modified') !== false || field('CanvasFocus') !== 'unavailable')
    fail(409, 'native_open_effects_unverified', 'execution', 'The host receipt reports solving, modification or focus effects outside the declared open.');
  return { documentId, target, principalId: run.principalId, executionId, objectCount: field('ObjectCount') as number };
}

/** The verified live binding of a module version, re-proven on every read (revocation/tamper fails closed). */
export function boundOrigin(store: Store, artifacts: Artifacts, actor: Actor, projectId: string, ref: DesignModuleVersionRef): NativeBinding | undefined {
  const binding = store.get<NativeBinding>('design_native_module_binding', recordKey(ref.moduleId, ref.version));
  if (!binding) return undefined;
  if (binding.projectId !== projectId || binding.moduleRef.moduleId !== ref.moduleId || binding.moduleRef.version !== ref.version) fail(409, 'native_binding_invalid', 'conflict', 'Stored native binding does not match this module version.');
  const proof = verifyGhSnapshot(store, artifacts, actor, projectId, binding.snapshotExecutionId, binding.snapshotRef);
  if (targetIdentity(proof.target) !== targetIdentity(binding.sourceTarget) || proof.generation !== binding.generation) fail(409, 'native_binding_invalid', 'conflict', 'Stored native binding no longer matches its snapshot proof.');
  return structuredClone(binding);
}

/** Exact open, explicit rebind and focus capability for GH module versions. Never solves, saves or edits. */
export class NativeModuleOpens {
  constructor(private readonly store: Store, private readonly modules: DesignModules, private readonly artifacts: Artifacts, private readonly returns: NativeModuleReturns) {}

  focus(): NativeFocusCapability { return nativeFocus(); }

  /** `projectId`, when given, must own the module (canvas actions run inside one project). */
  plan(actor: Actor, ref: DesignModuleVersionRef, projectId?: string): NativeOpenPlan {
    assertContract('DesignModuleVersionRef', ref);
    const entry = entryOf(this.modules, actor, ref, this.artifacts);
    if (projectId !== undefined && entry.projectId !== projectId) fail(403, 'module_project_mismatch', 'auth', 'The module version belongs to another project.');
    const format = /\.ghx$/i.test(entry.path) ? 'ghx' : 'gh';
    return {
      moduleRef: structuredClone(ref),
      entry: { path: entry.path, artifactRef: structuredClone(entry.artifactRef), contentHash: entry.artifact.contentHash, byteLength: entry.artifact.size, format },
      call: assertContract<OperationCall>('OperationCall', { kind: 'operation', name: GH_EXACT_OPEN.name, version: GH_EXACT_OPEN.version, parameters: { Path: '', ExpectedContentHash: entry.artifact.contentHash, ExpectedByteLength: entry.artifact.size } }),
      inputBindings: [assertContract<InputBinding>('InputBinding', { artifactRef: entry.artifactRef, slot: { kind: 'parameter', pointer: GH_EXACT_OPEN.pointer } })],
      target: { targetKind: 'Grasshopper', scope: 'Host' },
      effects: { mutability: 'mutating', declared: ['adds_gh_document_to_session', 'loads_component_types'], excluded: ['solve', 'save', 'file_path', 'canvas_focus'] },
      focus: nativeFocus(),
    };
  }

  /** Verifies a completed exact-open execution against the pinned entry of this module version. */
  verifyOpen(actor: Actor, ref: DesignModuleVersionRef, projectId: string, executionId: string): ReturnType<typeof verifyNativeOpen> {
    const entry = entryOf(this.modules, actor, ref, this.artifacts);
    if (entry.projectId !== projectId) fail(403, 'module_project_mismatch', 'auth', 'The module version belongs to another project.');
    return verifyNativeOpen(this.store, this.artifacts, actor, projectId, executionId, entry);
  }

  /** Current binding, if any, re-verified. */
  binding(actor: Actor, ref: DesignModuleVersionRef): NativeBinding | undefined {
    const version = this.modules.read(actor, ref);
    return boundOrigin(this.store, this.artifacts, actor, version.projectId, ref);
  }

  /** Public view of the re-verified binding; absent is a truthful 404, never an inferred binding. */
  bindingView(actor: Actor, ref: DesignModuleVersionRef): DesignNativeModuleBinding {
    const binding = this.binding(actor, ref);
    if (!binding) fail(404, 'native_binding_missing', 'validation', 'This module version has no verified native binding.');
    const { principalId: _principal, requestHash: _request, ...view } = binding;
    return assertContract<DesignNativeModuleBinding>('DesignNativeModuleBinding', view);
  }

  /**
   * Explicitly bind an exact module version to the document opened from its bytes. Requires the verified
   * open receipt, an unmodified snapshot of that same document, and equal archived content facts; a changed
   * document is refused (both sides stay intact) rather than silently becoming the baseline.
   */
  rebind(actor: Actor, ref: DesignModuleVersionRef, request: NativeRebindRequest): DesignNativeModuleOrigin {
    assertContract('DesignModuleVersionRef', ref);
    if (!request || typeof request.clientRequestId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(request.clientRequestId) || typeof request.openExecutionId !== 'string' || typeof request.snapshotExecutionId !== 'string')
      fail(400, 'native_rebind_invalid', 'validation', 'Rebinding requires a request identity, the open execution and a snapshot execution.');
    assertContract('ArtifactRef', request.snapshotRef);
    if (actor.kind !== 'user') fail(403, 'workflow_user_required', 'auth', 'A user must rebind a native module.');
    return this.store.transaction(() => {
      const entry = entryOf(this.modules, actor, ref, this.artifacts);
      if (!/\.gh$/i.test(entry.path)) fail(409, 'native_return_format_mismatch', 'validation', 'Publish-return replaces the entry with a binary .gh snapshot; this entry has another format.');
      const key = digest([ref.moduleId, ref.version, actor.principalId, request.clientRequestId]), requestHash = digest(request);
      const prior = this.store.get<{ requestHash: string }>('design_native_module_rebind', key);
      if (prior) {
        if (prior.requestHash !== requestHash) fail(409, 'native_rebind_request_conflict', 'conflict', 'This request identity already bound different native evidence.');
        return this.returns.origin(actor, ref.moduleId, ref.version);
      }
      const opened = verifyNativeOpen(this.store, this.artifacts, actor, entry.projectId, request.openExecutionId, entry);
      const captured = verifyGhSnapshot(this.store, this.artifacts, actor, entry.projectId, request.snapshotExecutionId, request.snapshotRef);
      if (opened.principalId !== actor.principalId || captured.principalId !== actor.principalId) fail(403, 'native_return_owner_required', 'auth', 'Use the open and snapshot executions you accepted yourself.');
      const openHost = metadataOf(opened.target), snapHost = metadataOf(captured.target);
      if (!openHost || !snapHost || opened.target.deviceId !== captured.target.deviceId || openHost.hostInstanceId !== snapHost.hostInstanceId || captured.documentId !== opened.documentId)
        fail(409, 'native_rebind_target_mismatch', 'conflict', 'The snapshot is not of the document opened from this module version.');
      if (captured.sourceModified !== false || captured.objectCount !== opened.objectCount)
        fail(409, 'native_rebind_content_mismatch', 'conflict', 'The document changed before it was bound; publish it as a new version or reopen the exact version.');
      const pinned = ghDefinitionFacts(entry.bytes, entry.path), returned = ghDefinitionFacts(readFileSync(this.artifacts.path(request.snapshotRef)), 'snapshot.gh');
      if (!pinned.facts || !returned.facts) fail(409, 'native_rebind_content_unverified', 'capability', `Archived content could not be compared (${pinned.facts ? '' : pinned.reason}${returned.facts ? '' : ' ' + returned.reason}).`.replace(' ()', ''));
      const fingerprint = ghContentFingerprint(pinned.facts);
      if (ghContentFingerprint(returned.facts) !== fingerprint)
        fail(409, 'native_rebind_content_mismatch', 'conflict', 'The captured document differs from the pinned version; both are kept. Publish it as a new version instead of rebinding.');
      const binding: NativeBinding = {
        moduleRef: structuredClone(ref), projectId: entry.projectId, principalId: actor.principalId, clientRequestId: request.clientRequestId, requestHash,
        openExecutionId: request.openExecutionId, snapshotExecutionId: request.snapshotExecutionId, snapshotRef: structuredClone(request.snapshotRef),
        sourceTarget: captured.target, generation: captured.generation, documentId: opened.documentId, contentFingerprint: fingerprint, boundAt: now(),
      };
      this.store.put('design_native_module_binding', recordKey(ref.moduleId, ref.version), binding);
      this.store.put('design_native_module_rebind', key, { requestHash, binding });
      // The bound snapshot is also the live document's content observation (generation is never content evidence).
      this.returns.baselines.observe(actor, entry.projectId, request.snapshotExecutionId, request.snapshotRef);
      return this.returns.origin(actor, ref.moduleId, ref.version);
    });
  }
}
