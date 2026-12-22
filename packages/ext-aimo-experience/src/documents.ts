// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { defineDoc, type JsonObject } from '@earendil-works/pi-durable';

export const ExperienceState = defineDoc<{ runs: Record<string, { taskId?: number; recall?: JsonObject; capture?: JsonObject; manual?: JsonObject; model?: JsonObject | null }> } & JsonObject>({ checkpointWhen: () => false,
  kind: 'aimo.experience', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ runs: {} }),
});
export const ModelRoles = defineDoc<{ roles: Record<string, { role: string; provider: string; id: string; configRevision: string }> } & JsonObject>({ checkpointWhen: () => false,
  kind: 'aimo.model_roles', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ roles: {} }),
});

export const AgentProfile = defineDoc<JsonObject>({ checkpointWhen: () => false, kind: 'pi.agent', version: 1, scope: 'conversation', history: 'rewindable', fork: 'asOf', initial: () => ({}) });
