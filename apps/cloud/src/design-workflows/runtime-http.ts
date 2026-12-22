// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { assertContract } from '@aimo/contracts';
import type { DesignContentBaselineCheck, DesignContentBaselineStatus, DesignContentObservationReceipt, DesignContentObservationRecord, DesignWorkflowPartialRerunSubmit, DesignWorkflowRun, DesignWorkflowRunAvailability, DesignWorkflowRunControls, DesignWorkflowRunPortValues, DesignWorkflowRunRebind, DesignWorkflowRunRecovery, DesignWorkflowRunSubmit, DesignWorkflowRunProjection } from '@aimo/contracts';
import type { Actor } from '../auth.js';
import { fail } from '../store.js';
import { stableIdentity } from './inputs.js';
import { readAvailability, readPortValues, readRecovery } from './run-status.js';
import { readControls, type WorkflowRunControlsView } from './run-controls.js';
import type { WorkflowRuns } from './runs.js';

/**
 * Splits the canonical runtime `inputs` from the rest of a submit body for the domain service. Omitted inputs
 * stay undefined: a rerun then defaults to its source run's frozen inputs, while an explicit list always wins.
 */
function withInputs<T extends DesignWorkflowRunSubmit | DesignWorkflowPartialRerunSubmit>(schema: 'DesignWorkflowRunSubmit' | 'DesignWorkflowPartialRerunSubmit', body: Record<string, unknown>): { request: T; inputs: T['inputs'] } {
  const { inputs, ...request } = assertContract<T>(schema, body);
  return { request: request as T, inputs };
}

/**
 * Runtime-mapping HTTP adapter. The common CloudHttp layer still performs session, Origin and CSRF checks
 * and validates canonical requests/responses; this adapter validates direct callers too.
 */
export class WorkflowRuntimeHttp {
  constructor(private readonly runs: WorkflowRuns) {}

  submit(actor: Actor, body: Record<string, unknown>): Promise<DesignWorkflowRun> {
    const { request, inputs } = withInputs<DesignWorkflowRunSubmit>('DesignWorkflowRunSubmit', body);
    return this.runs.submit(actor, request, { inputs });
  }

  rerun(actor: Actor, body: Record<string, unknown>): Promise<DesignWorkflowRun> {
    const { request, inputs } = withInputs<DesignWorkflowPartialRerunSubmit>('DesignWorkflowPartialRerunSubmit', body);
    return this.runs.rerun(actor, request, { inputs });
  }

  previewRerun(actor: Actor, body: Record<string, unknown>): Promise<DesignWorkflowRunProjection> {
    const { request, inputs } = withInputs<DesignWorkflowPartialRerunSubmit>('DesignWorkflowPartialRerunSubmit', body);
    return this.runs.previewRerun(actor, request, { inputs });
  }

  rebind(actor: Actor, runId: string, body: Record<string, unknown>): Promise<DesignWorkflowRun> {
    const request = assertContract<DesignWorkflowRunRebind>('DesignWorkflowRunRebind', body);
    return this.runs.rebind(actor, runId, request.bindingId, request.clientRequestId);
  }

  recovery(actor: Actor, runId: string): DesignWorkflowRunRecovery { stableIdentity(runId); return readRecovery(this.runs, actor, runId); }
  availability(actor: Actor, runId: string): DesignWorkflowRunAvailability { stableIdentity(runId); return readAvailability(this.runs, actor, runId); }
  portValues(actor: Actor, runId: string): DesignWorkflowRunPortValues { stableIdentity(runId); return readPortValues(this.runs, actor, runId); }
  /** Scheduling, cancel, worker usage and adoption facts as the canonical controls DTO. */
  controls(actor: Actor, runId: string): DesignWorkflowRunControls { stableIdentity(runId); return controlsDto(readControls(this.runs, actor, runId)); }

  observeContent(actor: Actor, projectId: string, body: Record<string, unknown>): DesignContentObservationReceipt {
    const request = assertContract<DesignContentObservationRecord>('DesignContentObservationRecord', body);
    if (actor.kind !== 'user') fail(403, 'workflow_user_required', 'auth', 'A user must record content observations.');
    this.runs.service.project(actor, projectId);
    return this.runs.baselines.observe(actor, projectId, request.executionId, request.snapshotRef);
  }

  checkApply(actor: Actor, projectId: string, body: Record<string, unknown>): DesignContentBaselineStatus {
    const request = assertContract<DesignContentBaselineCheck>('DesignContentBaselineCheck', body);
    this.runs.service.project(actor, projectId);
    return this.runs.baselines.checkApply(projectId, request.target, request.expectedContentHash);
  }
}

/** Canonical projection of the internal view: worker usage is recorded only, with no limit. */
function controlsDto(view: WorkflowRunControlsView): DesignWorkflowRunControls { return view; }
