// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { CapabilityCatalog, ConversationWorkingSet, Device, ParameterProgram, TargetAddress, TargetList } from '@aimo/contracts/web';
import { targetKey, targetMetadata } from '../target-presentation.js';
import { observationFresh } from '../status-refresh.js';

export interface ProgramTargetCandidate { target: TargetAddress; label: string }

/** UI candidates only; dispatch still revalidates scope and capabilities on Cloud. */
export function programTargetCandidates(program: ParameterProgram, scope: ConversationWorkingSet, devices: Device[], observations: TargetList[], catalogs: CapabilityCatalog[]): ProgramTargetCandidate[] {
  const result = new Map<string, ProgramTargetCandidate>();
  for (const entry of scope.entries) {
    if (!entry.target || !['edit', 'output'].includes(entry.role)) continue;
    const target = entry.target, metadata = targetMetadata(target);
    const device = devices.find(value => value.deviceId === target.deviceId);
    const observation = observations.find(value => value.deviceId === target.deviceId);
    const catalog = catalogs.find(value => value.deviceId === target.deviceId);
    if (device?.connectionState !== 'online' || !observation || !observationFresh(observation.observedAt) || !catalog || !observationFresh(catalog.observedAt)) continue;
    if (catalog.routerStatus !== 'Ready' || metadata && catalog.hostStatus !== 'Ready') continue;
    const live = observation.targets.find(value => targetKey(value.target) === targetKey(target) && value.availability === 'Ready');
    if (!live) continue;
    const execution = program.execution;
    if (execution.kind === 'code') {
      const lanes = { CSharpCode: { kind: 'Rhino', scope: 'RhinoDocument' }, GhCode: { kind: 'Grasshopper', scope: 'GhComponent' } };
      const expected = lanes[execution.lane];
      if (!catalog.codeLanes.includes(execution.lane) || !expected || metadata?.targetKind !== expected.kind || metadata.scope !== expected.scope) continue;
    } else {
      const matching = catalog.operations.filter(value => value.name === execution.name && value.version === execution.version && (metadata ? value.source === 'host' && value.scope === metadata.scope && (value.targetKind === 'Any' || value.targetKind === metadata.targetKind) : value.source === 'router' && value.scope === 'Host'));
      if (matching.length !== 1) continue;
    }
    const document = metadata && 'documentId' in metadata ? metadata.documentId : undefined;
    result.set(targetKey(target), { target: structuredClone(live.target), label: `${entry.label} · ${device.displayName}${document ? ` · ${metadata!.hostInstanceId.slice(0, 8)}/${document.slice(0, 8)}` : ''}` });
  }
  return [...result.values()];
}
