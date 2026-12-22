// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { errorMessage } from './error-copy.js';
import { relationPanelText } from './relation-panel.text.js';
import { createElement as h, useMemo, useState } from 'react';
import { useReactFlow } from '@xyflow/react';
import type { DesignRelationKind, DesignWorkflowNode, DesignWorkflowRelation } from '@aimo/contracts/web';
import { relationKinds, relationPresentation } from './relations.js';

/**
 * Whether the panel offers a type change for a relation. `fixedKindIds` are relations whose type is not theirs to
 * change here: an intent link would lose its purpose, note and sketch, so it is edited only in its link editor.
 */
export function relationKindChangeable(relation: Pick<DesignWorkflowRelation, 'relationId' | 'kind'>, options: { update: boolean; readonly: boolean; readonlyIds?: readonly string[]; fixedKindIds?: readonly string[] }): boolean {
  return options.update && !options.readonly && !options.readonlyIds?.includes(relation.relationId) && !options.fixedKindIds?.includes(relation.relationId) && ['references', 'navigates_to', 'contains'].includes(relation.kind);
}

export function RelationPanel({ nodes, relations, visible, toggle, readonly, readonlyIds = [], fixedKindIds = [], inspect, remove, update }: {
  nodes: DesignWorkflowNode[]; relations: DesignWorkflowRelation[]; visible: DesignRelationKind[];
  update?(id: string, kind: 'references' | 'navigates_to' | 'contains'): Promise<void>;
  fixedKindIds?: string[];
  toggle(kind: DesignRelationKind): void; readonly: boolean; readonlyIds?: string[]; inspect(id: string): void; remove(id: string): Promise<void>;
}) {
  const [open, setOpen] = useState(false), [limit, setLimit] = useState(100), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const flow = useReactFlow();
  const names = useMemo(() => new Map(nodes.map(node => [node.instanceId, node.title])), [nodes]);
  const shown = useMemo(() => relations.filter(relation => visible.includes(relation.kind)), [relations, visible]);
  const focus = (id: string) => { inspect(id); void flow.fitView({ nodes: [{ id }], includeHiddenNodes: true, maxZoom: 1, padding: .3 }); };
  return h('details', { className: 'design-relations', open, onToggle: (event: React.SyntheticEvent<HTMLDetailsElement>) => setOpen(event.currentTarget.open) },
    h('summary', {}, relationPanelText.summary(shown.length, relations.length)),
    open && h('div', {},
      h('div', { className: 'design-relation-filters', role: 'group', 'aria-label': relationPanelText.filters }, ...relationKinds.map(kind => {
        const presentation = relationPresentation[kind];
        return h('label', { key: kind, title: presentation.description }, h('input', { type: 'checkbox', checked: visible.includes(kind), onChange: () => toggle(kind) }), h('span', { style: { borderBottom: `2px ${presentation.dash ? 'dashed' : 'solid'} ${presentation.color}` } }, presentation.label), h('small', {}, presentation.description));
      })),
      h('ul', { 'aria-label': relationPanelText.list }, ...shown.slice(0, limit).map(relation => {
        const presentation = relationPresentation[relation.kind];
        return h('li', { key: relation.relationId }, h('span', {}, presentation.label),
          h('button', { onClick: () => focus(relation.source.nodeId) }, names.get(relation.source.nodeId) ?? relation.source.nodeId), h('span', {}, '→'),
          h('button', { onClick: () => focus(relation.target.nodeId) }, names.get(relation.target.nodeId) ?? relation.target.nodeId),
          update && relationKindChangeable(relation, { update: true, readonly, readonlyIds, fixedKindIds }) && h('select', {
            'aria-label': relationPanelText.changePurpose(names.get(relation.source.nodeId), names.get(relation.target.nodeId)), value: relation.kind, disabled: busy,
            onChange: (event: React.ChangeEvent<HTMLSelectElement>) => { const kind = event.target.value as 'references' | 'navigates_to' | 'contains'; setBusy(true); setError(''); void update(relation.relationId, kind).catch(error => setError(error instanceof Error ? errorMessage(error) : relationPanelText.saveFailed)).finally(() => setBusy(false)); },
          }, ...(['references', 'navigates_to', 'contains'] as const).map(kind => h('option', { key: kind, value: kind }, relationPresentation[kind].label))),
          relation.kind === 'data_binding' && h('small', {}, `${relation.source.portId} → ${relation.target.portId}`),
          readonly || readonlyIds.includes(relation.relationId) || presentation.readonly ? h('small', {}, relationPanelText.readonly) : h('button', { disabled: busy, 'aria-label': relationPanelText.removeLabel(presentation.label, names.get(relation.source.nodeId), names.get(relation.target.nodeId)), onClick: () => { setBusy(true); setError(''); void remove(relation.relationId).catch(error => setError(error instanceof Error ? errorMessage(error) : relationPanelText.saveFailed)).finally(() => setBusy(false)); } }, relationPanelText.remove));
      })),
      shown.length > limit && h('button', { onClick: () => setLimit(value => value + 100) }, relationPanelText.showMore(Math.min(limit, shown.length))),
      error && h('p', { role: 'alert' }, error),
    ),
  );
}
