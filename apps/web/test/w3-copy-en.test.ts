// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { CanvasTaskArea, ParameterDefinition } from '@aimo/contracts/web';

Object.defineProperty(globalThis, 'navigator', { value: { languages: ['en-US'], language: 'en-US' }, configurable: true });

const modules = [
  'code-source-model', 'code-source', 'durable-workers', 'instance-parameters',
  'module-picker', 'module-source', 'program-card', 'project-runtime-control',
  'project-runtime-state', 'workflow-editor', 'workflow-freeze', 'workflow-launch-model',
  'workflow-launch-panel', 'workflow-launch-store', 'workflow-location', 'workflow-run-model',
  'workflow-run-panel', 'workflow-run-store', 'workflow-validation', 'parameter-error-copy',
];

test('all w3 copy tables select English, cover the same keys, and contain no Han characters', async () => {
  for (const name of modules) {
    const module = await import(`../src/design-canvas/${name}.text.js`);
    const exportName = name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase()) + 'Text';
    const { zh, en } = module[exportName + 'ByLocale'];
    assert.equal(module[exportName], en, name);
    assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort(), name);
    for (const [key, value] of Object.entries(en)) {
      assert.equal(typeof value, typeof zh[key], `${name}.${key}`);
      for (const sample of [0, 1, 2, 'Sample']) {
        const rendered = typeof value === 'function' ? value(...Array(value.length).fill(sample)) : value;
        assert.equal(typeof rendered, 'string', `${name}.${key}`);
        assert.doesNotMatch(rendered as string, /\p{Script=Han}/u, `${name}.${key}`);
      }
    }
  }
});

test('English count copy handles singular and plural forms', async () => {
  const { programCardText } = await import('../src/design-canvas/program-card.text.js');
  const { projectRuntimeControlText } = await import('../src/design-canvas/project-runtime-control.text.js');
  const { workflowRunPanelText } = await import('../src/design-canvas/workflow-run-panel.text.js');
  const { workflowValidationText } = await import('../src/design-canvas/workflow-validation.text.js');
  assert.equal(programCardText.moreParameters(1), '1 more parameter · Expand');
  assert.equal(programCardText.moreParameters(2), '2 more parameters · Expand');
  assert.match(projectRuntimeControlText.previewCounts(1, 1), /1 conversation will.*1 unfinished legacy run will/);
  assert.match(projectRuntimeControlText.previewCounts(2, 2), /2 conversations will.*2 unfinished legacy runs will/);
  assert.equal(workflowRunPanelText.staleSteps(1), '1 step needs updating');
  assert.equal(workflowRunPanelText.staleSteps(2), '2 steps need updating');
  assert.equal(workflowValidationText.nodeMapping(1), 'Draft node mapping (1 instance path)');
  assert.equal(workflowValidationText.nodeMapping(2), 'Draft node mapping (2 instance paths)');
});

test('workflow refusals map known codes and retain unknown server messages verbatim', async () => {
  const { launchRefusalText } = await import('../src/design-canvas/workflow-launch-model.js');
  const { workflowRefusalText } = await import('../src/design-canvas/workflow-run-model.js');
  const serverText = '服务端原文';
  for (const code of ['workflow_stale', 'workflow_binding_required', 'workflow_input_required', 'workflow_execution_cycle', 'workflow_rerun_reconciliation_required']) {
    assert.doesNotMatch(launchRefusalText(code, serverText), /\p{Script=Han}/u, code);
  }
  assert.equal(workflowRefusalText('workflow_rerun_source_active', serverText), 'The source run has not ended. Wait for it to end before rerunning from a step.');
  assert.equal(workflowRefusalText(undefined, serverText), serverText);
  assert.ok(workflowRefusalText('future_code', serverText).endsWith(serverText));
  assert.ok(launchRefusalText('workflow_future_code', serverText).endsWith(serverText));
});

test('English source handoffs and validation errors preserve user-authored labels', async () => {
  const { nativeEditorHandoff, decodeSource } = await import('../src/design-canvas/code-source-model.js');
  const { parameterErrorCopy } = await import('../src/design-canvas/parameter-error-copy.js');
  const { parameterError } = await import('@aimo/contracts/web');
  const cases: Array<[Partial<ParameterDefinition>, unknown]> = [
    [{ type: 'number' }, 'bad'], [{ type: 'integer' }, 1.5],
    [{ type: 'number', minimum: 2 }, 1], [{ type: 'number', maximum: 2 }, 3],
    [{ type: 'number', step: 2 }, 1], [{ type: 'boolean' }, 'true'],
    [{ type: 'string' }, 'x'.repeat(4097)], [{ type: 'enum', options: ['a'] }, 'b'],
  ];
  for (const [partial, value] of cases) {
    const def = { name: 'sample', label: 'Sample', default: 0, ...partial } as ParameterDefinition;
    assert.ok(parameterError(def, value));
    assert.doesNotMatch(parameterErrorCopy(def, value)!, /\p{Script=Han}/u);
  }
  const def = { name: 'height', label: '用户参数', type: 'number', default: 1 } as ParameterDefinition;
  assert.equal(parameterErrorCopy(def, 2), null);
  assert.equal(parameterErrorCopy(def, 'bad'), '用户参数: Enter a valid number');
  for (const filename of ['sample.py', 'sample.cs', 'sample.txt']) {
    const handoff = nativeEditorHandoff({ filename });
    assert.doesNotMatch(handoff.label + handoff.explanation, /\p{Script=Han}/u);
  }
  assert.doesNotMatch(nativeEditorHandoff({ filename: 'sample.gh', moduleKind: 'gh_definition' }).explanation, /\p{Script=Han}/u);
  assert.equal(decodeSource(new TextEncoder().encode('用户源码').buffer), '用户源码');
  assert.throws(() => decodeSource(new ArrayBuffer(262145)), /256 KiB/);
});

test('English rerun gates remove only limits resolved by fresh bindings', async () => {
  const { WorkflowRunStore } = await import('../src/design-canvas/workflow-run-store.js');
  const { availabilityReasonText } = await import('../src/design-canvas/workflow-run-model.js');
  const { wfRun } = await import('./workflow-run-fixtures.js');
  const store = new WorkflowRunStore({
    api: { request: async () => { throw new Error('Unexpected request'); } },
    state: { projectId: 'p', boardId: 'b', areas: [] as CanvasTaskArea[], runs: [] },
    edit: async () => {}, requestRunRefresh: () => {},
  });
  store.state.facts.r1 = { run: wfRun('r1', '2026-10-13T00:00:00Z', { bindingSnapshotId: undefined }) };
  const panel = { runId: 'r1', selected: [], redefine: { source: 'draft' as const, phase: 'ready' as const, issues: [], selections: {} } };
  assert.deepEqual(store.gate(panel).limits, ['Rerun conditions have not been read']);
  const resolved = availabilityReasonText('binding_not_current');
  const unresolved = availabilityReasonText('source_host_offline');
  store.state.facts.r1.availability = {
    workflowRunId: 'r1', viewable: true, runnable: false,
    reasons: ['binding_not_current', 'source_host_offline'],
    nodes: [{ instancePath: ['a'], viewable: true, runnable: false, reasons: ['binding_not_current', 'source_host_offline'] }],
  };
  assert.deepEqual(store.gate(panel).limits, [unresolved]);
  assert.equal(store.stepRunnable(panel, { runnable: false, limits: [resolved] } as never), true);
  assert.equal(store.stepRunnable(panel, { runnable: false, limits: [unresolved] } as never), false);
});

test('English validation and runtime panels render translated UI without altering node titles', async () => {
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { WorkflowValidation } = await import('../src/design-canvas/workflow-validation.js');
  const { ProjectRuntimePanel } = await import('../src/design-canvas/project-runtime-control.js');
  const validation = WorkflowValidation({
    validation: { status: 'success', data: { expandedNodeCount: 1, instancePaths: ['sample'], executableRelations: [] } },
    nodes: [{ instanceId: 'sample', kind: 'action', title: 'Sample step', ports: [] }],
    onDismiss: () => {},
  });
  const html = renderToStaticMarkup(validation!);
  assert.doesNotMatch(html, /\p{Script=Han}/u);
  assert.match(html, /Workflow validation passed/);
  assert.match(html, /Sample step/);
  const runtime = ProjectRuntimePanel({
    state: { defaultRuntime: 'legacy-0.85', canManageRuntime: true, busy: false },
    controller: { preview: async () => {}, confirm: async () => {} } as never,
  });
  assert.doesNotMatch(renderToStaticMarkup(runtime), /\p{Script=Han}/u);
});
