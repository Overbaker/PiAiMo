// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { defineDoc, type JsonObject } from '@earendil-works/pi-durable';
import type { WorkflowState } from '@aimo/host-api';
export const WorkflowRunsDoc = defineDoc<{ runs: Record<string, WorkflowState & JsonObject>; requests: Record<string, { digest: string; runId: string }> }>({ checkpointWhen: () => false, kind: 'aimo.workflow_runs', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ runs: {}, requests: {} }) });
export const documents = [WorkflowRunsDoc];
