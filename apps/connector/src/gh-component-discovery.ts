// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { assertSchema } from '@aimo/contracts/executor';
import type { DiscoveredTarget, OperationCapability, TargetAddress } from '@aimo/contracts/executor';
import { field, operationRun } from './generated/router-client.js';
import { array, isUuid, object, safeText } from './reports.js';
import type { RouterPort } from './router.js';

// Product identity: AiMo.Grasshopper/Component/AiMoComponent.cs, TypeGuid.
export const AIMO_GH_COMPONENT_TYPE_ID = '8c51ec38-7255-495a-8bcc-ec4be09116ab';
const pageSize = 200;
const maxPages = 8;

/** Read-only, bounded inventory. No component is created or inferred from a name. */
export async function discoverGhComponents(router: RouterPort, deviceId: string, document: Extract<TargetAddress, { kind: 'host_selector'; scope: 'GhDocument' }>, operation: OperationCapability, budgetMs = 5_000): Promise<{ targets: DiscoveredTarget[]; complete: boolean }> {
  const targets: DiscoveredTarget[] = [];
  const seen = new Set<string>();
  let total: number | undefined;
  const deadline = performance.now() + budgetMs;
  try {
    for (let page = 0; page < maxPages; page++) {
      const remaining = Math.min(5, (deadline - performance.now()) / 1000);
      if (remaining <= 0) return { targets, complete: false };
      const parameters = { Filter: '', Page: { Offset: page * pageSize, Limit: pageSize } };
      assertSchema(operation.parameterSchema, parameters);
      const request = operationRun(operation.name, operation.version, {
        hostInstanceId: document.hostInstanceId, targetKind: 'Grasshopper', scope: 'GhDocument', documentId: document.documentId,
        agentId: 'aimo-connector-discovery', conversationId: 'aimo-connector-discovery', timeoutSeconds: remaining, parameters,
      });
      const report = await router.execute(request);
      const payload = object(field(report, 'payload'));
      const info = object(field(report, 'targetInfo'));
      if (field(report, 'runId') !== request.runId || field(report, 'status') !== 'Succeeded' || field(report, 'success') !== true || field(payload, 'documentId') !== document.documentId || field(info, 'documentId') !== document.documentId) return { targets: [], complete: false };
      const raw = field(payload, 'components'); const count = field(payload, 'totalCount'); const truncated = field(payload, 'truncated');
      if (!Array.isArray(raw) || raw.length > pageSize || !Number.isSafeInteger(count) || Number(count) < 0 || typeof truncated !== 'boolean') return { targets: [], complete: false };
      if (total !== undefined && total !== count) return { targets: [], complete: false };
      total = Number(count);
      const offset = page * pageSize;
      if (raw.length !== Math.min(pageSize, Math.max(0, total - offset)) || truncated !== (offset + raw.length < total)) return { targets: [], complete: false };
      for (const value of array(raw)) {
        const component = object(value); const instanceId = field(component, 'instanceId'); const typeId = field(component, 'componentGuid');
        if (!isUuid(instanceId) || !isUuid(typeId) || seen.has(instanceId.toLowerCase())) return { targets: [], complete: false };
        seen.add(instanceId.toLowerCase());
        if (typeId.toLowerCase() !== AIMO_GH_COMPONENT_TYPE_ID) continue;
        const target: TargetAddress = { kind: 'host_selector', deviceId, hostInstanceId: document.hostInstanceId, targetKind: 'Grasshopper', scope: 'GhComponent', documentId: document.documentId!, componentId: instanceId };
        const observedAt = new Date().toISOString();
        targets.push({ target, availability: 'Ready', displayName: safeText(field(component, 'nickName') || field(component, 'name'), 256) || 'AiMoGH component', observation: { state: 'unknown', observedAt } });
      }
      if (!truncated) return { targets, complete: true };
    }
  } catch { return { targets: [], complete: false }; }
  return { targets, complete: false };
}
