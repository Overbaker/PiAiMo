// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { assertContract } from '@aimo/contracts';
import type { DesignNativeModuleReturn, DesignNativeModuleReturnReceipt, DesignNativeModuleOrigin, DesignNativeModuleCreate, DesignModuleView } from '@aimo/contracts';
import type { Actor } from '../auth.js';
import type { Artifacts } from '../artifacts.js';
import { Store, digest, fail } from '../store.js';
import { targetIdentity } from '../working-set.js';
import type { DesignModules } from './modules.js';
import { verifyGhSnapshot } from './gh-snapshot-proof.js';
import { ContentBaselines } from './content-baselines.js';
import { boundOrigin } from './native-open.js';

interface Publication { requestHash: string; receipt: DesignNativeModuleReturnReceipt }

/** Publishes captured source only; never changes native documents or upgrades workflow references. */
export class NativeModuleReturns {
  /** Verified snapshots are also content observations of their live document (never generation-based). */
  readonly baselines: ContentBaselines;
  constructor(private readonly store: Store, private readonly modules: DesignModules, private readonly artifacts: Artifacts) {
    this.baselines = new ContentBaselines(store, artifacts);
  }

  create(actor: Actor, projectId: string, request: DesignNativeModuleCreate): DesignModuleView {
    assertContract('DesignNativeModuleCreate', request);
    // list performs the same user/project authorization even on idempotent replay.
    this.modules.list(actor, projectId);
    if (actor.kind !== 'user') fail(403, 'workflow_user_required', 'auth', 'A user must create a native module.');
    return this.store.transaction(() => {
      const key = digest([projectId, actor.principalId, request.clientRequestId]), requestHash = digest(request);
      const prior = this.store.get<{ requestHash: string; result: DesignModuleView }>('design_native_module_create', key);
      if (prior) {
        if (prior.requestHash !== requestHash) fail(409, 'native_create_request_conflict', 'conflict', 'This request already identifies different native source inputs.');
        return structuredClone(prior.result);
      }
      const proof = verifyGhSnapshot(this.store, this.artifacts, actor, projectId, request.executionId, request.snapshotRef);
      if (proof.principalId !== actor.principalId) fail(403, 'native_return_owner_required', 'auth', 'Use the snapshot captured by your own accepted execution.');
      const result = this.modules.create(actor, projectId, { kind: 'gh_definition', title: request.title, entry: 'definition.gh', files: [{ path: 'definition.gh', artifactRef: request.snapshotRef }], ports: [], environment: { runtime: 'rhino', runtimeVersion: 'unverified', plugins: [] }, effects: 'unknown' });
      this.baselines.observe(actor, projectId, request.executionId, request.snapshotRef);
      this.store.put('design_native_module_create', key, { requestHash, result });
      return structuredClone(result);
    });
  }

  origin(actor: Actor, moduleId: string, version: number): DesignNativeModuleOrigin {
    const current = this.modules.latest(actor, moduleId);
    const source = this.modules.read(actor, { moduleId, version }), manifest = source.manifest;
    if (source.moduleId !== moduleId || source.contentHash !== digest(manifest)) fail(409, 'native_return_baseline_invalid', 'conflict', 'The stored module baseline no longer matches its immutable identity.');
    if (manifest.kind !== 'gh_definition') fail(409, 'native_return_adapter_unavailable', 'capability', 'This module has no native return adapter.');
    if (!/\.gh$/i.test(manifest.entry)) fail(409, 'native_return_format_mismatch', 'validation', 'A binary GH snapshot cannot replace a differently formatted entry.');
    const entry = manifest.files.find(file => file.path === manifest.entry)!;
    const artifact = this.artifacts.authorize(actor, entry.artifactRef);
    // An explicit, verified rebind (exact open + unmodified snapshot) supersedes the capture origin.
    const bound = boundOrigin(this.store, this.artifacts, actor, current.module.projectId, { moduleId, version });
    if (bound) return assertContract<DesignNativeModuleOrigin>('DesignNativeModuleOrigin', { moduleRef: { moduleId, version }, moduleRevision: current.module.revision, currentVersion: current.version.version, snapshotRef: entry.artifactRef, sourceTarget: bound.sourceTarget, generation: bound.generation });
    if (!artifact.sourceExecutionId) fail(409, 'native_return_baseline_unverified', 'capability', 'Native return requires an original source snapshot bound to an observed document.');
    const proof = verifyGhSnapshot(this.store, this.artifacts, actor, current.module.projectId, artifact.sourceExecutionId, entry.artifactRef);
    return assertContract<DesignNativeModuleOrigin>('DesignNativeModuleOrigin', { moduleRef: { moduleId, version }, moduleRevision: current.module.revision, currentVersion: current.version.version, snapshotRef: entry.artifactRef, sourceTarget: proof.target, generation: proof.generation });
  }

  publish(actor: Actor, moduleId: string, request: DesignNativeModuleReturn): DesignNativeModuleReturnReceipt {
    assertContract('DesignNativeModuleReturn', request);
    return this.store.transaction(() => {
      const current = this.modules.latest(actor, moduleId); // Project authorization also applies to replay.
      if (actor.kind !== 'user') fail(403, 'workflow_user_required', 'auth', 'A user must publish native changes.');
      const key = digest([moduleId, actor.principalId, request.clientRequestId]), requestHash = digest(request);
      const previous = this.store.get<Publication>('design_native_module_return', key);
      if (previous) {
        if (previous.requestHash !== requestHash) fail(409, 'native_return_request_conflict', 'conflict', 'Request identity already represents different native changes.');
        return structuredClone(previous.receipt);
      }
      if (current.module.revision !== request.expectedRevision || current.version.version !== request.sourceVersion)
        fail(409, 'native_return_stale', 'conflict', 'Module changed; preserve both native and cloud versions and review the new baseline.');
      const manifest = current.version.manifest;
      const baseline = this.origin(actor, moduleId, request.sourceVersion);
      const returned = verifyGhSnapshot(this.store, this.artifacts, actor, current.module.projectId, request.executionId, request.snapshotRef);
      if (returned.principalId !== actor.principalId) fail(403, 'native_return_owner_required', 'auth', 'Publish the snapshot captured by your own accepted execution.');
      if (targetIdentity(baseline.sourceTarget) !== targetIdentity(returned.target) || baseline.generation !== returned.generation)
        fail(409, 'native_return_target_changed', 'conflict', 'Returned source belongs to a different document or lifetime; explicit rebinding is required.');
      // Existing ports/environment remain declarations, not verified native compatibility.
      const next = { ...structuredClone(manifest), effects: 'unknown' as const, files: manifest.files.map(file => file.path === manifest.entry ? { ...file, artifactRef: request.snapshotRef } : structuredClone(file)) };
      const accepted = this.modules.update(actor, moduleId, request.expectedRevision, next);
      // The returned native content becomes the document's latest observation; dependents are reported stale.
      this.baselines.observe(actor, current.module.projectId, request.executionId, request.snapshotRef);
      const receipt = assertContract<DesignNativeModuleReturnReceipt>('DesignNativeModuleReturnReceipt', { ...accepted, previousVersion: { moduleId, version: request.sourceVersion }, executionId: request.executionId, snapshotRef: request.snapshotRef, sourceTarget: returned.target, verification: 'source_only' });
      this.store.put('design_native_module_return', key, { requestHash, receipt } satisfies Publication);
      return structuredClone(receipt);
    });
  }
}
