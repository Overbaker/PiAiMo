// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { canonicalJson } from '@aimo/contracts';
import type { CapabilityProfileSemantics } from '@aimo/contracts';
import { createHash } from 'node:crypto';
const contentHash = (value: string) => 'sha256:' + createHash('sha256').update(value).digest('hex');
import { fileInputPolicies } from '../file-policy.js';
import { policies } from '../managed-output-policy.js';

export const CONNECTOR_POLICY_VERSION = 'aimo/connector-policy/v1';
export function catalogPolicyIdentity(): CapabilityProfileSemantics['policies'] {
  const digest = (rules: unknown) => contentHash(canonicalJson(rules));
  return {
    fileBinding: { id: 'aimo/file-binding/v1', ruleDigest: digest({ rules: fileInputPolicies, directoryInputs: false, literalPaths: false, sequences: false }) },
    managedOutput: { id: 'aimo/managed-output/v1', ruleDigest: digest({ rules: policies, path: 'aimo-managed-output', overwrite: false, sequenceOutputs: false, namePattern: '^[A-Za-z0-9][A-Za-z0-9_-]{0,79}\\.(?:gh|3dm)$' }) },
    documentSave: { id: 'aimo/document-save/v1', ruleDigest: digest({ rules: policies.filter(rule => rule.name.includes('save_document')), emptyPath: 'in_place', nonemptyPath: 'managed_output', preferMerged: true }) },
  };
}
