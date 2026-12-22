// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { targetPresentationText as text } from './target-presentation.text.js';
import type { TargetAddress, TargetList } from '@aimo/contracts/web';
export const targetMetadata = (target: TargetAddress) => target.kind === 'host_handle' ? target.metadata : target.kind === 'host_selector' ? target : null;
export function targetKey(target: TargetAddress): string {
  const m = targetMetadata(target);
  return [target.deviceId, m?.hostInstanceId, m?.targetKind, m?.scope, m && 'documentId' in m ? m.documentId : '', m && 'componentId' in m ? m.componentId : ''].join(':');
}
export class TargetPresentation {
  private readonly aliases = new Map<string, string>();
  private readonly counters = new Map<string, number>();
  private readonly named = new Map<string, Map<string, number>>();
  label(target: TargetAddress, observedName: string): string {
    const m = targetMetadata(target); if (!m) return text.localProcessing;
    const key = targetKey(target);
    if (observedName && !/^(unnamed|untitled|Rhino document|Grasshopper document|未命名)\*?$/i.test(observedName.trim())) { // han-allow: recognizes host-authored unnamed document titles
      const nameKey = m.targetKind + ':' + observedName;
      let instances = this.named.get(nameKey); if (!instances) { instances = new Map(); this.named.set(nameKey, instances); }
      if (!instances.has(key)) instances.set(key, instances.size + 1);
      const ordinal = instances.get(key)!; return ordinal === 1 ? observedName : `${observedName} · ${ordinal}`;
    }
    if (!this.aliases.has(key)) {
      const group = target.deviceId + ':' + m.targetKind + ':' + m.scope;
      const next = (this.counters.get(group) ?? 0) + 1; this.counters.set(group, next);
      this.aliases.set(key, text.alias(m.targetKind === 'Grasshopper' ? 'GH' : 'Rhino', m.scope === 'GhComponent' ? text.component : text.document, next));
    }
    return this.aliases.get(key)!;
  }
  documents(list: TargetList | null): Array<{ index: number; target: TargetAddress; label: string; group: string; association: string }> {
    if (!list) return [];
    return list.targets.flatMap((entry, index) => {
      const m = targetMetadata(entry.target); if (!m || m.scope === 'Host') return [];
      const relation = list.relationships?.find(r => r.hostInstanceId === m.hostInstanceId && 'documentId' in m && r.ghDocumentId === m.documentId);
      const parent = relation && list.targets.find(e => { const p = targetMetadata(e.target); return p?.hostInstanceId === m.hostInstanceId && p.targetKind === 'Rhino' && 'documentId' in p && p.documentId === relation.rhinoDocumentId; });
      const association = parent ? `${this.label(parent.target, parent.displayName)} · ${{ native: text.native, creation: text.creation, runtime: text.runtime }[relation!.source]}` : m.targetKind === 'Grasshopper' ? text.unconfirmed : text.rhinoDocument;
      return [{ index, target: entry.target, label: this.label(entry.target, entry.displayName), group: text.group(m.hostInstanceId.slice(0, 8), association), association }];
    });
  }
}
export const targetPresentation = new TargetPresentation();
