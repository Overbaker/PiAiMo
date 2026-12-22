// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { defineExtension, type Extension } from '@earendil-works/pi-durable';
import type { HostApi } from '@aimo/host-api';
import { createWorkflowTasks } from './tasks.js';
export const manifest = { name: 'design-workflows', version: '0.1.0', order: 40, dependsOn: ['aimo-core'] } as const;
export function createExtension(host: HostApi): Extension {
  const services = new Proxy({} as NonNullable<HostApi['designWorkflows']>, { get(_target, key) {
    const domain = host.designWorkflows;
    if (!domain) throw new Error('workflow_domain_services_unavailable');
    return Reflect.get(domain, key);
  } });
  const tasks = createWorkflowTasks(host, services);
  return defineExtension({ name: manifest.name, tasks: [tasks.supervisor, tasks.node] });
}
export * from './documents.js';
export * from './graph.js';
export * from './tasks.js';
