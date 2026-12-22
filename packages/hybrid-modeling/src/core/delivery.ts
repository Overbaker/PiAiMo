// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { requireThat, type Vec3 } from './contracts.js';
import { createArchitecturalPatch } from './architectural.js';
import { encodeGlb } from './glb.js';
import { fingerprint, sha256 } from './hash.js';
import { requestParameter, type IntentRevision } from './intent.js';
import { distance } from './mesh.js';
import { patchMesh } from './mesh-fit.js';
import { evaluatePatch, type DerivativeDomain } from './surfaces.js';
import { nonempty, snapshot } from './validation.js';

export type RoofValues = { span: number; depth: number; rise: number };
/**
 * A delivered version of an accepted part: exact program values, dependency asset identities, preview and evaluation
 * digests. Delivered versions form an append-only chain; reopening and editing produces a child version.
 */
export interface DeliveryVersion {
  version: string; parent: string | null; partId: string; intentRevision: string; topologyRevision: string;
  values: RoofValues; programHash: string; dependencies: string[];
  preview: { mediaType: 'model/gltf-binary'; hash: string; bytes: number };
  protectedAnchors: { id: string; u: number; v: number; point: Vec3 }[];
  report: { passed: boolean; notes: string[]; protectedMaxDrift: number };
  hash: string;
}
export interface Delivery { version: DeliveryVersion; glb: Uint8Array; }

function roofPatch(values: RoofValues, topologyRevision: string) {
  const domain: DerivativeDomain = { topologyRevision, objectiveRevision: 'deliver', correspondenceRevision: 'uv' };
  return createArchitecturalPatch({ kind: 'roof', ...values }, domain);
}
function seal(body: Omit<DeliveryVersion, 'hash' | 'version'>): DeliveryVersion {
  const hash = fingerprint(body); return snapshot({ ...body, version: 'delivery-' + hash.slice(7, 19), hash });
}
/** Builds the first delivered version. The native Rhino model itself is produced later by the parent's host run. */
export function deliverRoof(input: { partId: string; intent: IntentRevision; values: RoofValues; programHash: string; dependencies: string[]; topologyRevision: string }): Delivery {
  requireThat(nonempty(input.partId) && nonempty(input.programHash) && input.dependencies.every(nonempty), 'invalid_delivery');
  const patch = roofPatch(input.values, input.topologyRevision), glb = encodeGlb(patchMesh(patch));
  const protectedAnchors = input.intent.protectedAnchors.map(a => ({ id: a.id, u: a.u, v: a.v, point: evaluatePatch(patch, a.u, a.v) }));
  return { glb, version: seal({ parent: null, partId: input.partId, intentRevision: input.intent.revision, topologyRevision: input.topologyRevision, values: { ...input.values },
    programHash: input.programHash, dependencies: [...input.dependencies], preview: { mediaType: 'model/gltf-binary', hash: sha256(glb), bytes: glb.byteLength },
    protectedAnchors, report: { passed: true, notes: [], protectedMaxDrift: 0 } }) };
}
/** Verifies that a stored version still matches its content hash (tamper and drift detection on reopen). */
export function verifyDelivery(version: DeliveryVersion, glb?: Uint8Array): void {
  const { hash, version: id, ...body } = version;
  requireThat(fingerprint(body) === hash && id === 'delivery-' + hash.slice(7, 19), 'delivery_tampered');
  if (glb) requireThat(sha256(glb) === version.preview.hash && glb.byteLength === version.preview.bytes, 'delivery_preview_mismatch');
}
/**
 * Reopen a delivered version and change one declared parameter. Out-of-domain values are refused before anything is
 * produced; the child keeps the same program, dependencies and protected anchors, and fails when a protected anchor
 * would move beyond tolerance (for example changing the span moves supports the user protected).
 */
export function reopenAndEdit(previous: Delivery, intent: IntentRevision, name: keyof RoofValues, value: number, tolerance: number): Delivery {
  verifyDelivery(previous.version, previous.glb);
  requireThat(intent.revision === previous.version.intentRevision, 'delivery_intent_mismatch');
  const request = requestParameter(intent, name, value);
  if (!request.accepted) throw Object.assign(new Error('parameter_out_of_domain'), { proposal: request.proposal, code: 'parameter_out_of_domain' });
  const values = { ...previous.version.values, [name]: value }, patch = roofPatch(values, previous.version.topologyRevision), glb = encodeGlb(patchMesh(patch));
  const drift = previous.version.protectedAnchors.map(a => distance(evaluatePatch(patch, a.u, a.v), a.point)), max = Math.max(0, ...drift);
  const notes = drift.flatMap((d, i) => d > tolerance ? [`protected anchor ${previous.version.protectedAnchors[i].id} moved ${d.toFixed(4)}`] : []);
  const { hash: _hash, version: _id, ...kept } = previous.version;
  return { glb, version: seal({ ...kept, parent: previous.version.version, values, preview: { mediaType: 'model/gltf-binary', hash: sha256(glb), bytes: glb.byteLength },
    report: { passed: notes.length === 0, notes, protectedMaxDrift: max } }) };
}
