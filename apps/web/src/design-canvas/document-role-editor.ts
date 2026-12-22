// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { documentRoleEditorText } from './document-role-editor.text.js';
import { createElement as h } from 'react';
import type { DesignDocumentRole, DesignWorkflowNode } from '@aimo/contracts/web';
import { askText } from '../dom.js';

const presets: Array<Omit<DesignDocumentRole, 'roleId' | 'requiredOperations'>> = [
  { title: documentRoleEditorText.editRhino, targetKind: 'Rhino', scope: 'RhinoDocument', use: 'edit' },
  { title: documentRoleEditorText.readRhino, targetKind: 'Rhino', scope: 'RhinoDocument', use: 'read' },
  { title: documentRoleEditorText.outputRhino, targetKind: 'Rhino', scope: 'RhinoDocument', use: 'output' },
  { title: documentRoleEditorText.editGh, targetKind: 'Grasshopper', scope: 'GhDocument', use: 'edit' },
  { title: documentRoleEditorText.readGh, targetKind: 'Grasshopper', scope: 'GhDocument', use: 'read' },
  { title: documentRoleEditorText.runGh, targetKind: 'Grasshopper', scope: 'GhComponent', use: 'edit' },
  { title: documentRoleEditorText.readRevit, targetKind: 'Revit', scope: 'RevitDocument', use: 'read' },
];

/** Template purpose only. Selecting a purpose cannot grant access to any native document. */
export function DocumentRoleEditor({ nodes, node, roles, disabled, save }: { nodes: DesignWorkflowNode[]; node: DesignWorkflowNode; roles: DesignDocumentRole[]; disabled: boolean; save(nodes: DesignWorkflowNode[], roles: DesignDocumentRole[]): Promise<void> }) {
  if (node.kind === 'subworkflow' || node.kind === 'resource') return null;
  const current = roles.find(role => role.roleId === node.documentRoleId);
  const assign = async (value: string): Promise<void> => {
    let nextRoles = roles, roleId = value;
    if (value.startsWith('new:')) {
      const preset = presets[Number(value.slice(4))]; if (!preset || roles.length >= 128) return;
      roleId = crypto.randomUUID();
      let title = preset.title, suffix = 2;
      while (roles.some(role => role.title === title)) title = `${preset.title} ${suffix++}`;
      nextRoles = [...roles, { ...preset, title, roleId, requiredOperations: [] }];
    }
    await save(nodes.map(value => {
      if (value.instanceId !== node.instanceId) return value;
      const { documentRoleId: _old, ...rest } = value;
      return roleId ? { ...rest, documentRoleId: roleId } : rest;
    }), nextRoles);
  };
  const unused = roles.filter(role => !nodes.some(value => value.documentRoleId === role.roleId));
  return h('details', { className: 'design-document-roles' },
    h('summary', {}, documentRoleEditorText.stepPurpose),
    h('p', {}, documentRoleEditorText.help),
    h('select', { 'aria-label': documentRoleEditorText.stepDocument, value: node.documentRoleId ?? '', disabled, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => void assign(event.target.value) },
      h('option', { value: '' }, documentRoleEditorText.unspecified),
      roles.length > 0 && h('optgroup', { label: documentRoleEditorText.shared }, ...roles.map(role => h('option', { key: role.roleId, value: role.roleId }, role.title + (roles.filter(value => value.title === role.title).length > 1 ? ` · ${role.roleId.slice(0, 6)}` : '')))),
      h('optgroup', { label: documentRoleEditorText.newPurpose, disabled: roles.length >= 128 }, ...presets.map((preset, index) => h('option', { key: index, value: `new:${index}` }, preset.title))),
    ),
    current && h('button', { disabled, onClick: () => void askText(documentRoleEditorText.purposeName, documentRoleEditorText.name, current.title).then(title => title?.trim() ? save(nodes, roles.map(role => role.roleId === current.roleId ? { ...role, title: title.trim() } : role)) : undefined) }, documentRoleEditorText.rename),
    unused.length > 0 && h('button', { disabled, onClick: () => void save(nodes, roles.filter(role => !unused.some(value => value.roleId === role.roleId))) }, documentRoleEditorText.removeUnused(unused.length)),
  );
}
