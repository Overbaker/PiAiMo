// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ArtifactRef } from '@aimo/contracts';
import type { AnchorV1 } from '../../apps/cloud/src/anchor-entities.js';

/** Fixed observations for browser journeys; publication still validates and stamps the real artifact. */
export function scenarioAnchor(basis: ArtifactRef, projection: ArtifactRef | null, runId: string, options: { anchorId?: string; status?: 'observed' | 'unverified' | 'failed'; value?: number } = {}): AnchorV1 {
  const status = options.status ?? 'observed';
  return {
    schemaVersion: 'aimo/anchor-entity/v1', anchorId: options.anchorId ?? 'e2e-width', title: '入口净宽', kind: 'metric',
    target: { type: 'artifact.scalar', artifactRef: basis, jsonPointer: '/width', valueType: 'number', unit: 'm' },
    constraint: { operator: 'gte', value: 2.4, unit: 'm', sourceRefs: [{ kind: 'artifact', artifactRef: basis }] },
    state: { status, value: status === 'observed' ? options.value ?? 2.6 : null, unit: status === 'unverified' ? null : 'm', observedAt: status === 'unverified' ? null : '2026-10-15T00:00:00Z', sourceRunId: status === 'unverified' ? null : runId, sourceExecutionId: null, documentVersion: null, resolvedCount: null, truncated: false, confidence: null, evidenceRefs: status === 'unverified' ? [] : [{ kind: 'artifact', artifactRef: basis }], error: status === 'failed' ? { code: 'fixture_missing', message: '测试目标暂不可解析' } : null },
    projection, assetRefs: [{ ref: { kind: 'artifact', artifactRef: basis }, purpose: 'requirement' }], shared: [], parentAnchorRef: null,
    authors: [{ kind: 'agent', runId, toolCallId: 'server-stamps-this', at: '2026-10-15T00:00:00Z' }],
  };
}
