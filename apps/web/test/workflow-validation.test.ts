// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReactFlowProvider } from '@xyflow/react';
import type { AuthSession, DesignWorkflowNode } from '@aimo/contracts/web';
import { ApiClient } from '../src/api.js';
import { DesignCanvasController, type CanvasFlowView } from '../src/design-canvas/controller.js';
import { WorkflowEditor } from '../src/design-canvas/workflow-editor.js';
import {
  WorkflowValidation,
  mapInstancePaths,
  type WorkflowValidationResult,
} from '../src/design-canvas/workflow-validation.js';

const session = (principalId: string): AuthSession => ({
  principal: { principalId },
  csrfToken: 'csrf-token-val',
  expiresAt: '2099-01-01T00:00:00Z',
}) as AuthSession;

function mockDraftView(publishedVersion?: number): CanvasFlowView {
  return {
    workflow: {
      workflowId: 'wf-root-1',
      projectId: 'proj-1',
      title: '主设计流程',
      draftRevision: 1,
      publishedVersions: publishedVersion !== undefined ? [publishedVersion] : [],
      createdAt: '2026-09-22T00:00:00Z',
      updatedAt: '2026-09-22T00:00:00Z',
    },
    draft: {
      workflowId: 'wf-root-1',
      projectId: 'proj-1',
      revision: 1,
      title: '主设计流程',
      nodes: [
        { instanceId: 'step_geometry', kind: 'action', title: '几何处理', ports: [] },
        { instanceId: 'sub_facade', kind: 'subworkflow', title: '立面子流程', ports: [], workflowRef: { workflowId: 'wf-child-1', version: 1 } },
      ],
      relations: [],
      publicPorts: [],
      updatedAt: '2026-09-22T00:00:00Z',
    },
    publishedVersion,
  } as CanvasFlowView;
}

test('mapInstancePaths maps instancePaths back to top-level draft nodes including subworkflow children', () => {
  const nodes: DesignWorkflowNode[] = [
    { instanceId: 'step_1', kind: 'action', title: '步骤 1', ports: [] },
    { instanceId: 'sub_2', kind: 'subworkflow', title: '子流程 2', ports: [] },
    { instanceId: 'step_3', kind: 'action', title: '步骤 3', ports: [] },
  ];
  const paths = [
    'step_1',
    'sub_2',
    'sub_2/inner_a',
    'sub_2/inner_b',
    'step_3',
    'orphan_node/inner',
  ];

  const map = mapInstancePaths(paths, nodes);
  assert.deepEqual(map.get('step_1'), ['step_1']);
  assert.deepEqual(map.get('sub_2'), ['sub_2', 'sub_2/inner_a', 'sub_2/inner_b']);
  assert.deepEqual(map.get('step_3'), ['step_3']);
  assert.deepEqual(map.get('orphan_node'), ['orphan_node/inner']);
});

test('WorkflowValidation component renders success metrics, node mapping details, and supports dismissal and node focus', () => {
  const nodes: DesignWorkflowNode[] = [
    { instanceId: 'step_a', kind: 'action', title: '生成曲面', ports: [] },
    { instanceId: 'step_b', kind: 'action', title: '划分网格', ports: [] },
  ];
  const validation: WorkflowValidationResult = {
    status: 'success',
    data: {
      expandedNodeCount: 2,
      instancePaths: ['step_a', 'step_b'],
      executableRelations: [
        { sourcePath: 'step_a', targetPath: 'step_b', kind: 'depends_on' },
      ],
    },
  };

  let dismissed = false;
  let focused: string | undefined;
  const element = WorkflowValidation({
    validation,
    nodes,
    onFocusNode: id => { focused = id; },
    onDismiss: () => { dismissed = true; },
  });

  const html = renderToStaticMarkup(element!);
  assert.match(html, /is-success/);
  assert.match(html, /role="status"/);
  assert.match(html, /✓ 流程校验通过/);
  assert.match(html, /展开节点数：2/);
  assert.match(html, /可执行关系数：1/);
  assert.match(html, /草稿节点映射（2 个实例路径）/);
  assert.match(html, /生成曲面/);
  assert.match(html, /划分网格/);

  // Test dismiss button click
  const header = (element as any).props.children[0];
  const closeBtn = header.props.children[1];
  closeBtn.props.onClick();
  assert.equal(dismissed, true);

  // Test focus button click inside details
  const details = (element as any).props.children[2];
  const list = details.props.children[1];
  const firstNodeItem = list.props.children[0];
  const nodeBtn = firstNodeItem.props.children[0];
  nodeBtn.props.onClick();
  assert.equal(focused, 'step_a');
});

test('WorkflowValidation component renders failure code and message with explicit unlocated notice', () => {
  const nodes: DesignWorkflowNode[] = [
    { instanceId: 'n1', kind: 'action', title: '步骤 1', ports: [] },
  ];
  const validation: WorkflowValidationResult = {
    status: 'failure',
    code: 'workflow_execution_cycle',
    message: 'Expanded execution dependencies must be acyclic.',
  };

  let dismissed = false;
  const element = WorkflowValidation({
    validation,
    nodes,
    onDismiss: () => { dismissed = true; },
  });
  const html = renderToStaticMarkup(element!);
  assert.match(html, /is-failure/);
  assert.match(html, /role="alert"/);
  assert.match(html, /✕ 流程校验失败/);
  assert.match(html, /错误码：workflow_execution_cycle/);
  assert.match(html, /Expanded execution dependencies must be acyclic\./);
  assert.match(html, /无法定位到具体节点/);
  assert.equal(html.includes('定位到相关节点'), false);
  assert.equal(html.includes('design-validation-highlight-button'), false);

  const header = (element as any).props.children[0];
  const closeBtn = header.props.children[1];
  closeBtn.props.onClick();
  assert.equal(dismissed, true);
});

test('WorkflowValidation failure does not forge correlation on instance ID substring collisions', () => {
  const nodes: DesignWorkflowNode[] = [
    { instanceId: 'step_1', kind: 'action', title: '初始体量', ports: [] },
    { instanceId: 'step_10', kind: 'action', title: '立面深化', ports: [] },
    { instanceId: 'input', kind: 'action', title: '输入参数', ports: [] },
  ];

  // Case 1: Message contains 'step_10'. Substring matching would have falsely matched both 'step_1' and 'step_10'.
  const element1 = WorkflowValidation({
    validation: {
      status: 'failure',
      code: 'workflow_node_invalid',
      message: 'Node step_10 has an invalid title.',
    },
    nodes,
  });
  const html1 = renderToStaticMarkup(element1!);
  assert.match(html1, /无法定位到具体节点/);
  assert.equal(html1.includes('定位到相关节点'), false);
  assert.equal(html1.includes('初始体量'), false);
  assert.equal(html1.includes('立面深化'), false);
  assert.equal(html1.includes('design-validation-highlight-button'), false);
  assert.equal(html1.includes('button'), false);

  // Case 2: Message contains common English word 'input'. Substring matching would have falsely matched node 'input'.
  const element2 = WorkflowValidation({
    validation: {
      status: 'failure',
      code: 'workflow_input_required',
      message: 'Required input is neither bound nor publicly exposed.',
    },
    nodes,
  });
  const html2 = renderToStaticMarkup(element2!);
  assert.match(html2, /无法定位到具体节点/);
  assert.equal(html2.includes('定位到相关节点'), false);
  assert.equal(html2.includes('输入参数'), false);
  assert.equal(html2.includes('design-validation-highlight-button'), false);
});

test('WorkflowValidation failure handles subworkflow error without forging node links', () => {
  const nodes: DesignWorkflowNode[] = [
    {
      instanceId: 'sub_nested_panel',
      kind: 'subworkflow',
      title: '嵌套立面构件',
      ports: [],
      workflowRef: { workflowId: 'child-wf', version: 1 },
    },
  ];

  const element = WorkflowValidation({
    validation: {
      status: 'failure',
      code: 'workflow_execution_cycle',
      message: 'Expanded execution dependencies must be acyclic.',
    },
    nodes,
  });
  const html = renderToStaticMarkup(element!);
  assert.match(html, /is-failure/);
  assert.match(html, /错误码：workflow_execution_cycle/);
  assert.match(html, /Expanded execution dependencies must be acyclic\./);
  assert.match(html, /无法定位到具体节点/);
  assert.equal(html.includes('定位到相关节点'), false);
  assert.equal(html.includes('定位节点：嵌套立面构件'), false);
});

test('WorkflowValidation failure handles missing subworkflow reference error when workflowRef is absent', () => {
  const nodes: DesignWorkflowNode[] = [
    {
      instanceId: 'sub_nested_panel',
      kind: 'subworkflow',
      title: '嵌套立面构件',
      ports: [],
    },
  ];

  const element = WorkflowValidation({
    validation: {
      status: 'failure',
      code: 'workflow_reference_required',
      message: 'Subworkflow sub_nested_panel requires an exact version.',
    },
    nodes,
  });
  const html = renderToStaticMarkup(element!);
  assert.match(html, /is-failure/);
  assert.match(html, /错误码：workflow_reference_required/);
  assert.match(html, /Subworkflow sub_nested_panel requires an exact version\./);
  assert.match(html, /无法定位到具体节点/);
  assert.equal(html.includes('定位到相关节点'), false);
  assert.equal(html.includes('定位节点：嵌套立面构件'), false);
});


test('WorkflowValidation correctly formats various cloud validation error codes', () => {
  const nodes: DesignWorkflowNode[] = [
    { instanceId: 'leaf_1', kind: 'action', title: '执行单元', ports: [] },
  ];

  const cases = [
    { code: 'workflow_role_invalid', msg: 'Document roles need unique identities and readable titles.' },
    { code: 'workflow_execution_cycle', msg: 'Expanded execution dependencies must be acyclic.' },
    { code: 'workflow_containment_cycle', msg: 'Workflow containment must be acyclic.' },
    { code: 'workflow_binding_incompatible', msg: 'Relation rel_1 has incompatible typed ports.' },
    { code: 'workflow_input_required', msg: 'Required input is neither bound nor publicly exposed.' },
    { code: 'workflow_input_duplicate', msg: 'An input port can only have one value source.' },
    { code: 'workflow_id_invalid', msg: 'instanceId must be a stable identifier.' },
    { code: 'workflow_subworkflow_forbidden', msg: 'Subworkflows must belong to the same authorized project.' },
    { code: 'workflow_edges_exceeded', msg: 'Expanded workflow exceeds the dependency limit.' },
    { code: 'workflow_parameters_invalid', msg: 'leaf_1: Invalid instance parameters.' },
    { code: 'workflow_module_ports_stale', msg: 'Module ports differ from the pinned module version.' },
  ];

  for (const item of cases) {
    const el = WorkflowValidation({
      validation: { status: 'failure', code: item.code, message: item.msg },
      nodes,
    });
    const html = renderToStaticMarkup(el!);
    assert.match(html, new RegExp(`错误码：${item.code}`));
    assert.match(html, /is-failure/);
    assert.match(html, /role="alert"/);
    assert.match(html, /无法定位到具体节点/);
  }
});

test('read-only published version returns null and does not render validation or editing controls', () => {
  const api = new ApiClient();
  api.session = session('usr-1');
  let requests = 0;
  api.request = async () => { requests++; throw new Error('Must not request'); };
  const controller = new DesignCanvasController(api, 'proj-1', 'board-1');
  const publishedView = mockDraftView(1);

  const html = renderToStaticMarkup(
    h(ReactFlowProvider, null,
      h(WorkflowEditor, {
        controller,
        view: publishedView,
        selected: undefined,
        changed: () => {},
        parameterDrafts: new Map(),
      })
    )
  );

  assert.equal(html, '', 'Published version must return null');
  assert.equal(html.includes('验证'), false);
  assert.equal(html.includes('保存为版本'), false);
  assert.equal(requests, 0, 'No network requests for read-only view');
});

test('editable draft view renders validation and editing controls without test backdoor props', () => {
  const api = new ApiClient();
  api.session = session('usr-1');
  const controller = new DesignCanvasController(api, 'proj-1', 'board-1');
  const draftView = mockDraftView();

  const html = renderToStaticMarkup(
    h(ReactFlowProvider, null,
      h(WorkflowEditor, {
        controller,
        view: draftView,
        selected: undefined,
        changed: () => {},
        parameterDrafts: new Map(),
      })
    )
  );

  assert.match(html, /class="design-workflow-editor"/);
  assert.match(html, /aria-label="编辑流程"/);
  assert.match(html, /<button[^>]*>验证<\/button>/);
  assert.match(html, /<button[^>]*>保存为版本<\/button>/);
  assert.match(html, /<button[^>]*>＋ 设计动作<\/button>/);
  assert.match(html, /<button[^>]*>模块库<\/button>/);
});
