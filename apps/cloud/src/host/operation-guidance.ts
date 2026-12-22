// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { NormalizedOperation } from './catalog.js';
import { managedOutputPolicy } from '../managed-output-policy.js';

export function requiresSnapshotGeneration(operation: Pick<NormalizedOperation, 'source' | 'name' | 'version' | 'scope'>): boolean {
  return operation.scope === 'RhinoDocument'
    && managedOutputPolicy(operation.source, operation.name, operation.version, operation.scope)?.effect === 'snapshot_export';
}

export function operationGuidance(operation: NormalizedOperation): string | undefined {
  if (operation.source === 'host' && operation.name === 'capture_viewport') {
    return 'Call capture_viewport with the parameters in its schema. Omit managedOutput and Path: the captured image is returned as an artifact. Use the receipt artifact readPath with read.';
  }
  const policy = managedOutputPolicy(operation.source, operation.name, operation.version, operation.scope);
  if (!policy || policy.path === 'none') return undefined;
  const basis = requiresSnapshotGeneration(operation)
    ? ' This read-only snapshot export requires exactly one expectedGeneration from the snapshot or afterReceipt from a succeeded execution of this target.' : '';
  const defaultOutput = policy.path === 'required'
    ? ` With no explicit local Path, this operation defaults to managedOutput: { name: "result${policy.suffix}" } and returns the uploaded artifact in its receipt.` : '';
  return `For a new output, use a standalone operation with managedOutput: { name: "result${policy.suffix}" }. Omit parameters.Path; AiMo binds Path=aimo-managed-output and the Connector allocates the file.${defaultOutput}${basis}`;
}
