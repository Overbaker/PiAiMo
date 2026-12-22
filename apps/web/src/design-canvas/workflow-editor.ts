// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { workflowEditorText } from './workflow-editor.text.js';
import { createElement as h, useEffect, useRef, useState, useId } from 'react';
import { useReactFlow } from '@xyflow/react';
import type { DesignWorkflowDraftUpdate, DesignWorkflowNode, DesignWorkflowVersion, DesignWorkflowPublicPort, DesignWorkflowPort, DesignWorkflowValidation } from '@aimo/contracts/web';
import { ApiFailure } from '../api.js';
import { askText } from '../dom.js';
import { ModulePicker } from './module-picker.js';
import { InstanceParameters } from './instance-parameters.js';
import { DocumentRoleEditor } from './document-role-editor.js';
import { WorkflowValidation, type WorkflowValidationResult } from './workflow-validation.js';
import { launchRefusalText, locateFailure } from './workflow-launch-model.js';
import { WorkflowLaunchButton } from './workflow-launch-panel.js';
import type { DesignDocumentRole } from '@aimo/contracts/web';
import type { JsonObject } from '@aimo/contracts/web';
import type { CanvasFlowView, DesignCanvasController } from './controller.js';

/** Only cross-workflow structure is edited here; native module internals remain native. */
export function WorkflowEditor({ controller, view, selected, changed, parameterDrafts }: {
  controller: DesignCanvasController;
  view: CanvasFlowView;
  selected?: string;
  changed(view: CanvasFlowView): void;
  parameterDrafts: Map<string, JsonObject>;
}) {
  const flow = useReactFlow();
  const [busy, setBusy] = useState(false), [child, setChild] = useState('');
  const [target, setTarget] = useState(''), [relation, setRelation] = useState<'depends_on' | 'references' | 'navigates_to' | 'contains' | 'data_binding'>('depends_on');
  const [sourcePort, setSourcePort] = useState(''), [targetPort, setTargetPort] = useState('');
  useEffect(() => { setSourcePort(''); setTargetPort(''); }, [selected, target]);
  const [notice, setNotice] = useState('');
  const [moduleLibrary, setModuleLibrary] = useState(false);
  const [validation, setValidation] = useState<WorkflowValidationResult | null>(null);
  const live = useRef(true), pending = useRef(false);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);
  if (view.publishedVersion !== undefined) return null;
  const work = async (operation: () => Promise<void>): Promise<void> => {
    if (pending.current || !live.current) return;
    pending.current = true; setBusy(true); setNotice('');
    try { await operation(); }
    catch (error) { controller.report(error); }
    finally { pending.current = false; if (live.current) setBusy(false); }
  };
  const validate = async (): Promise<void> => {
    if (pending.current || !live.current) return;
    pending.current = true; setBusy(true); setNotice('');
    setValidation({ status: 'validating' });
    try {
      const result = await controller.api.request<DesignWorkflowValidation>('validateDesignWorkflow', { params: { id: view.workflow.workflowId } });
      if (live.current) setValidation({ status: 'success', data: result });
    } catch (error) {
      controller.report(error);
      if (live.current) {
        const code = error instanceof ApiFailure ? error.detail.code : (error as { detail?: { code?: string } })?.detail?.code ?? 'validation_error';
        const message = error instanceof ApiFailure ? error.detail.message : error instanceof Error ? error.message : String(error);
        setValidation({ status: 'failure', code, message, ...(error instanceof ApiFailure && error.detail.details ? { details: error.detail.details } : {}) });
      }
    } finally {
      pending.current = false;
      if (live.current) setBusy(false);
    }
  };
  const save = async (nodes: DesignWorkflowNode[], relations = view.draft.relations, publicPorts = view.draft.publicPorts, documentRoles: DesignDocumentRole[] | undefined = view.draft.documentRoles): Promise<void> => {
    if (!live.current) return;
    setValidation(null);
    const update: DesignWorkflowDraftUpdate = { expectedRevision: view.draft.revision, title: view.draft.title, nodes, relations, publicPorts, ...(documentRoles ? { documentRoles } : {}) };
    await controller.saveWorkflow(view.workflow.workflowId, update);
    const next = await controller.workflow(view.workflow.workflowId);
    if (live.current) {
      changed(next);
      const added = nodes.filter(node => !view.draft.nodes.some(old => old.instanceId === node.instanceId));
      // An explicit add reveals the new step; existing node coordinates are never rearranged.
      if (added.length) requestAnimationFrame(() => requestAnimationFrame(() => {
        if (live.current) void flow.fitView({ nodes: added.map(node => ({ id: node.instanceId })), maxZoom: 1, padding: 0.3, includeHiddenNodes: true });
      }));
    }
  };
  const node = view.draft.nodes.find(value => value.instanceId === selected);
  const targetNode = view.draft.nodes.find(value => value.instanceId === target);
  const outputs = node?.ports.filter(port => port.direction === 'output') ?? [], inputs = targetNode?.ports.filter(port => port.direction === 'input') ?? [];
  const portsReady = relation !== 'data_binding' || outputs.some(port => port.portId === sourcePort) && inputs.some(port => port.portId === targetPort);
  const exposedPort = (owner: DesignWorkflowNode, port: DesignWorkflowPort, existing: DesignWorkflowPublicPort[]): DesignWorkflowPublicPort => {
    let portId = port.portId, suffix = 1;
    while (existing.some(value => value.portId === portId)) portId = `${port.portId.slice(0, 110)}-${suffix++}`;
    return { portId, title: `${owner.title} · ${port.portId}`, direction: port.direction, target: { nodeId: owner.instanceId, portId: port.portId }, schema: port.schema, ...(port.required !== undefined ? { required: port.required } : {}) };
  };
  const addNode = async (added: DesignWorkflowNode): Promise<void> => {
    const ports = [...view.draft.publicPorts];
    // Required inputs stay explicit and valid when a reusable module first enters a workflow.
    for (const port of added.ports.filter(value => value.direction === 'input' && (value.required || added.kind === 'subworkflow'))) ports.push(exposedPort(added, port, ports));
    await save([...view.draft.nodes, added], view.draft.relations, ports);
  };
  const choices = controller.snapshot().workflows.filter(value => value.workflowId !== view.workflow.workflowId && value.publishedVersions.length);
  const addLabel = useId();
  // Every node is a file resource or an operation; modules, code steps and nested flows are all operations.
  return h('div', { className: 'design-workflow-editor', 'aria-label': workflowEditorText.editWorkflow },
    h('div', { className: 'design-workflow-editor-group', role: 'group', 'aria-labelledby': addLabel },
    h('span', { id: addLabel, className: 'design-workflow-editor-label' }, workflowEditorText.addOperation),
    h('button', { onClick: () => setModuleLibrary(value => !value), 'aria-expanded': moduleLibrary }, workflowEditorText.moduleLibrary),
    moduleLibrary && h(ModulePicker, { controller, disabled: busy, add: module => work(async () => {
      await addNode({ instanceId: crypto.randomUUID(), kind: 'module', title: module.manifest.title, moduleRef: { moduleId: module.moduleId, version: module.version }, ports: module.manifest.ports });
    }) }),
    h('button', { disabled: busy, onClick: () => void work(async () => {
      const title = await askText(workflowEditorText.addAction, workflowEditorText.name, workflowEditorText.defaultAction);
      if (title?.trim()) await save([...view.draft.nodes, { instanceId: crypto.randomUUID(), kind: 'action', title: title.trim(), ports: [] }]);
    }) }, workflowEditorText.action),
    h('select', { 'aria-label': workflowEditorText.publishedSubworkflow, value: child, disabled: busy, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => setChild(event.target.value) }, h('option', { value: '' }, workflowEditorText.chooseSubworkflow), ...choices.flatMap(value => value.publishedVersions.map(version => h('option', { key: `${value.workflowId}:${version}`, value: JSON.stringify([value.workflowId, version]) }, workflowEditorText.versionLabel(value.title, version))))),
    h('button', { disabled: busy || !child, onClick: () => void work(async () => {
      const [workflowId, version] = JSON.parse(child) as [string, number];
      const published = await controller.api.request<DesignWorkflowVersion>('getDesignWorkflowVersion', { params: { id: workflowId, version: String(version) } });
      await addNode({ instanceId: crypto.randomUUID(), kind: 'subworkflow', title: published.title, workflowRef: { workflowId, version }, ports: published.publicPorts.map(port => ({ portId: port.portId, direction: port.direction, schema: port.schema, ...(port.required !== undefined ? { required: port.required } : {}) })) });
    }) }, workflowEditorText.addSubworkflow)),
    node && h('button', { disabled: busy, onClick: () => void work(async () => {
      const title = await askText(workflowEditorText.renameStep, workflowEditorText.name, node.title);
      if (title?.trim()) await save(view.draft.nodes.map(value => value.instanceId === node.instanceId ? { ...value, title: title.trim() } : value));
    }) }, workflowEditorText.renameStep),
    node && h('button', { disabled: busy, onClick: () => void work(async () => {
      await save(view.draft.nodes.filter(value => value.instanceId !== node.instanceId), view.draft.relations.filter(value => value.source.nodeId !== node.instanceId && value.target.nodeId !== node.instanceId), view.draft.publicPorts.filter(value => value.target.nodeId !== node.instanceId));
    }) }, workflowEditorText.removeStep),
    node && node.ports.length > 0 && h('details', {}, h('summary', {}, workflowEditorText.publicPorts), ...node.ports.map(port => {
      const exposed = view.draft.publicPorts.some(value => value.target.nodeId === node.instanceId && value.target.portId === port.portId);
      return h('label', { key: port.portId }, h('input', { type: 'checkbox', checked: exposed, disabled: busy, onChange: () => void work(async () => {
        const ports = view.draft.publicPorts.filter(value => value.target.nodeId !== node.instanceId || value.target.portId !== port.portId);
        if (!exposed) ports.push(exposedPort(node, port, ports));
        await save(view.draft.nodes, view.draft.relations, ports);
      }) }), workflowEditorText.portLabel(port.direction === 'input' ? workflowEditorText.input : workflowEditorText.output, port.portId));
    })),
    node && h('select', { 'aria-label': workflowEditorText.relationUse, value: relation, disabled: busy, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => setRelation(event.target.value as typeof relation) }, h('option', { value: 'depends_on' }, workflowEditorText.after), h('option', { value: 'references' }, workflowEditorText.reference), h('option', { value: 'navigates_to' }, workflowEditorText.navigate), h('option', { value: 'contains' }, workflowEditorText.contains), h('option', { value: 'data_binding' }, workflowEditorText.dataConnection)),
    node && h('select', { 'aria-label': workflowEditorText.relatedStep, value: target, disabled: busy, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => setTarget(event.target.value) }, h('option', { value: '' }, workflowEditorText.chooseStep), ...view.draft.nodes.filter(value => value.instanceId !== node.instanceId).map(value => h('option', { key: value.instanceId, value: value.instanceId }, value.title))),
    node && relation === 'data_binding' && h('label', {}, workflowEditorText.outputPort, h('select', { 'aria-label': workflowEditorText.outputPort, value: sourcePort, disabled: busy, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => setSourcePort(event.target.value) }, h('option', { value: '' }, workflowEditorText.chooseOutput), ...outputs.map(port => h('option', { key: port.portId, value: port.portId }, port.portId)))),
    node && relation === 'data_binding' && h('label', {}, workflowEditorText.inputPort, h('select', { 'aria-label': workflowEditorText.inputPort, value: targetPort, disabled: busy, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => setTargetPort(event.target.value) }, h('option', { value: '' }, workflowEditorText.chooseInput), ...inputs.map(port => h('option', { key: port.portId, value: port.portId }, port.portId)))),
    node && h('button', { disabled: busy || !target || target === node.instanceId || !portsReady, onClick: () => void work(async () => {
      await save(view.draft.nodes, [...view.draft.relations, { relationId: crypto.randomUUID(), kind: relation, source: { nodeId: node.instanceId, ...(relation === 'data_binding' ? { portId: sourcePort } : {}) }, target: { nodeId: target, ...(relation === 'data_binding' ? { portId: targetPort } : {}) } }]);
    }) }, workflowEditorText.createRelation),
    h('button', { disabled: busy, onClick: () => void validate() }, workflowEditorText.validate),
    h('button', { disabled: busy, onClick: () => void work(async () => {
      const published = await controller.publishWorkflow(view.workflow.workflowId, view.draft.revision);
      if (live.current) setNotice(workflowEditorText.savedVersion(published.version));
    }) }, workflowEditorText.saveVersion),
    h(WorkflowLaunchButton, { controller, workflowId: view.workflow.workflowId, disabled: busy }),
    notice && h('span', { role: 'status' }, notice),
    busy && validation?.status !== 'validating' && h('span', { role: 'status' }, workflowEditorText.saving),
    h(WorkflowValidation, {
      validation: validation?.status === 'failure' ? { ...validation, message: launchRefusalText(validation.code, validation.message) } : validation,
      nodes: view.draft.nodes,
      onFocusNode: id => void flow.fitView({ nodes: [{ id }], includeHiddenNodes: true, maxZoom: 1, padding: 0.3 }),
      onDismiss: () => setValidation(null),
      located: validation?.status === 'failure' ? locateFailure(validation.message, view.draft.nodes, view.draft.relations, undefined, validation.details).map(path => ({ instancePath: path, title: view.draft.nodes.find(value => value.instanceId === path[0])?.title ?? path.join('/') })) : [],
      onLocatePath: path => void flow.fitView({ nodes: [{ id: path[0]! }], includeHiddenNodes: true, maxZoom: 1, padding: 0.3 }),
    }),
    node && h(DocumentRoleEditor, { key: node.instanceId, nodes: view.draft.nodes, node, roles: view.draft.documentRoles ?? [], disabled: busy, save: (nodes, roles) => work(() => save(nodes, view.draft.relations, view.draft.publicPorts, roles)) }),
    node?.moduleRef && h(InstanceParameters, { key: `${node.instanceId}:${node.moduleRef.moduleId}:${node.moduleRef.version}`, controller, node, drafts: parameterDrafts, disabled: busy, save: async values => {
      if (pending.current) throw new Error(workflowEditorText.savePending);
      pending.current = true; setBusy(true);
      try { await save(view.draft.nodes.map(value => value.instanceId === node.instanceId ? { ...value, parameters: values } : value)); }
      finally { pending.current = false; if (live.current) setBusy(false); }
    } }),
  );
}
