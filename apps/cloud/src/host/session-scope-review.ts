// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { parseJson, type TargetAddress, type RunIntent } from '@aimo/contracts';
import type { HostContext } from '@aimo/host-api';
import type { CloudServices } from '../services/index.js';
import type { Actor } from '../auth.js';
import type { RunRecord } from '../records.js';
import type { ConversationSnapshotService } from './snapshot-service.js';
import { targetIncarnation, targetReference } from './target-refs.js';
import { reviewScope, type ScopeReviewer, type ScopeReviewTarget } from './scope-review.js';

export function createSessionScopeReviewer(sessions: CloudServices, snapshot: ConversationSnapshotService,
  actor: (context: HostContext) => Actor, created: (context: HostContext, ref: string) => boolean): ScopeReviewer {
  return async (context, input) => {
    const port = sessions.options?.decisions;
    if (!port) return undefined;
    const observed = await snapshot.observedTargets(context);
    if (!observed.ok) return undefined;
    const describe = (ref: string, fallback?: TargetAddress): ScopeReviewTarget => {
      const observation = observed.value.find(value => value.targetRef === ref);
      const installed = observation ? sessions.devices.observed(observation.deviceId).targets.targets
        .find(value => targetIncarnation(value.target) === observation.incarnation)?.target : undefined;
      const address = installed ?? fallback;
      const metadata = address?.kind === 'host_handle' ? address.metadata : address;
      return { displayName: observation?.displayName ?? 'Scope resource',
        targetKind: metadata && 'targetKind' in metadata ? metadata.targetKind : address?.kind ?? 'unknown',
        documentKind: metadata && 'scope' in metadata ? metadata.scope : 'unknown',
        observed: !!observation, created: created(context, ref) };
    };
    let latestRequest = '';
    const request = sessions.store.all<{ runId: string; digest: string }>('durable_run_request').filter(value => {
      const record = sessions.store.get<RunRecord>('run', value.runId);
      return record?.projectId === context.projectId && record.principalId === context.principalId && record.run.conversationId === context.conversationId;
    }).at(-1);
    if (request) {
      try { latestRequest = parseJson<RunIntent>(request.digest, { maxBytes: 1_048_576 }).intent; }
      catch { return undefined; }
    } else latestRequest = sessions.store.all<RunRecord>('run').filter(value => value.run.conversationId === context.conversationId).at(-1)?.run.frozenInput.intent ?? '';
    if (!latestRequest.trim()) return undefined;
    return reviewScope(port, { latestRequest,
      changes: input.changes.map(change => ({ ...describe(change.targetRef), op: change.op, role: change.role })),
      currentScope: input.current.entries.map(entry => ({
        ...(entry.target ? describe(targetReference(entry.target.deviceId, targetIncarnation(entry.target)), entry.target)
          : { displayName: 'Reference artifact', targetKind: 'artifact', documentKind: 'file' }),
        role: entry.role === 'edit' ? 'editable' : entry.role === 'output' ? 'output' : 'reference',
      })),
    });
  };
}
