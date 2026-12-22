import { assertContract } from '@aimo/contracts/executor';
import type { HostRuntimeObservation } from '@aimo/contracts/executor';
import { operationRun, field } from './generated/router-client.js';
import type { RouterPort } from './router.js';

/** Called only after the host advertised this exact read-only operation. */
export async function observeRuntimeEnvironment(router: RouterPort, hostInstanceId: string, documentId: string, budgetMs: number, version = '1.0.0'): Promise<HostRuntimeObservation | undefined> {
  if (budgetMs < 1000) return undefined;
  try {
    const report = await router.execute(operationRun('observe_runtime_environment', version, {
      hostInstanceId, targetKind: 'Rhino', scope: 'RhinoDocument', documentId,
      agentId: 'aimo-connector-discovery', conversationId: 'aimo-connector-discovery', timeoutSeconds: Math.min(5, Math.floor(budgetMs / 1000)),
    }));
    if (field(report, 'success') !== true) return undefined;
    const payload = field(report, 'payload'), assemblies = field(payload, 'assemblies');
    if (!Array.isArray(assemblies)) return undefined;
    return assertContract<HostRuntimeObservation>('HostRuntimeObservation', {
      hostInstanceId, observedAt: new Date().toISOString(), runtime: field(payload, 'runtime'), runtimeVersion: field(payload, 'runtimeVersion'), complete: field(payload, 'complete'),
      assemblies: assemblies.map(value => ({ name: field(value, 'name'), version: field(value, 'version'), ...(version === '1.1.0' ? { moduleVersionId: field(value, 'moduleVersionId') } : {}) })),
    });
  } catch { return undefined; } // Legacy hosts and unavailable probes do not fabricate environment facts.
}
