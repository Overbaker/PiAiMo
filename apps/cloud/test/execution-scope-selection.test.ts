// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { OperationCapability, TargetAddress } from '@aimo/contracts';
import { closeOperationNames, editDistance, executionToolSelection, operationMatchesTarget, operationTokens } from '../src/execution-tools.js';
import type { ExecutionToolSurface } from '../src/execution-tools.js';
import { AGENT_BLOCKED_OPERATIONS } from '../src/agent-operation-policy.js';

/** The GH connector catalog as returned on 2026-09-14 (transcript 46bf1486): name, version, source, scope, kind, mutability. */
const OBSERVED: [string, string, 'host' | 'router', OperationCapability['scope'], OperationCapability['targetKind'], 'read_only' | 'mutating'][] = [
['gh_read_gh_file', '1.0.0', 'router', 'Host', 'Any', 'read_only'],
  ['gh_create_document', '1.1.0', 'host', 'Host', 'Grasshopper', 'mutating'],
  ['gh_add_component', '1.0.0', 'host', 'GhDocument', 'Grasshopper', 'mutating'],
  ['gh_associate_rhino_document', '1.0.0', 'host', 'GhDocument', 'Grasshopper', 'mutating'],
  ['gh_batch_get_component_type_info', '1.0.0', 'host', 'GhDocument', 'Grasshopper', 'read_only'],
  ['gh_batch_search_components', '1.0.0', 'host', 'GhDocument', 'Grasshopper', 'read_only'],
  ['gh_build_graph', '1.0.0', 'host', 'GhDocument', 'Grasshopper', 'mutating'],
  ['gh_capture_preview', '1.0.0', 'host', 'GhDocument', 'Grasshopper', 'read_only'],
  ['gh_clear_canvas', '1.0.0', 'host', 'GhDocument', 'Grasshopper', 'mutating'],
  ['gh_clear_graph', '1.0.0', 'host', 'GhDocument', 'Grasshopper', 'mutating'],
  ['gh_close_document', '1.0.0', 'host', 'GhDocument', 'Grasshopper', 'mutating'],
  ['gh_connect_components', '1.0.0', 'host', 'GhDocument', 'Grasshopper', 'mutating'],
  ['gh_delete_component', '1.0.0', 'host', 'GhDocument', 'Grasshopper', 'mutating'],
  ['gh_disconnect_components', '1.0.0', 'host', 'GhDocument', 'Grasshopper', 'mutating'],
  ['gh_expire_solution', '1.0.0', 'host', 'GhDocument', 'Grasshopper', 'mutating'],
  ['gh_get_available_components', '1.0.0', 'host', 'GhDocument', 'Grasshopper', 'read_only'],
  ['gh_get_canvas_state', '1.0.0', 'host', 'GhDocument', 'Grasshopper', 'read_only'],
  ['gh_get_component_info', '1.0.0', 'host', 'GhDocument', 'Grasshopper', 'read_only'],
  ['gh_get_component_type_info', '1.0.0', 'host', 'GhDocument', 'Grasshopper', 'read_only'],
  ['gh_get_document_info', '1.0.0', 'host', 'GhDocument', 'Grasshopper', 'read_only'],
  ['gh_get_graph', '1.0.0', 'host', 'GhDocument', 'Grasshopper', 'read_only'],
  ['gh_get_parameter_value', '1.0.0', 'host', 'GhDocument', 'Grasshopper', 'read_only'],
  ['gh_get_wire_graph', '1.0.0', 'host', 'GhDocument', 'Grasshopper', 'read_only'],
  ['gh_layout_components', '1.0.0', 'host', 'GhDocument', 'Grasshopper', 'mutating'],
  ['gh_list_component_categories', '1.0.0', 'host', 'GhDocument', 'Grasshopper', 'read_only'],
  ['gh_list_components', '1.0.0', 'host', 'GhDocument', 'Grasshopper', 'read_only'],
  ['gh_mutate_graph', '1.0.0', 'host', 'GhDocument', 'Grasshopper', 'mutating'],
  ['gh_open_document', '1.0.0', 'host', 'GhDocument', 'Grasshopper', 'mutating'],
  ['gh_prepare_preview', '1.0.0', 'host', 'GhDocument', 'Grasshopper', 'mutating'],
  ['gh_run_solution', '1.0.0', 'host', 'GhDocument', 'Grasshopper', 'mutating'],
  ['gh_save_document', '1.0.0', 'host', 'GhDocument', 'Grasshopper', 'mutating'],
  ['gh_save_document_as', '1.0.0', 'host', 'GhDocument', 'Grasshopper', 'mutating'],
  ['gh_search_components', '1.0.0', 'host', 'GhDocument', 'Grasshopper', 'read_only'],
  ['gh_set_parameter_value', '1.0.0', 'host', 'GhDocument', 'Grasshopper', 'mutating'],
  ['gh_update_component', '1.0.0', 'host', 'GhDocument', 'Grasshopper', 'mutating'],
];
const catalogOperations = (): OperationCapability[] => OBSERVED.map(([name, version, source, scope, targetKind, mutability]) => ({ name, version, source, scope, targetKind, mutability, fileParameterPointers: [], description: name, parameterSchema: { type: 'object', properties: { Value: { type: 'string' } } } }));
const device = 'device-one', host = 'host-one', documentId = 'doc-one';
const ghHost: TargetAddress = { kind: 'host_selector', deviceId: device, hostInstanceId: host, targetKind: 'Grasshopper', scope: 'Host' };
const ghDocument: TargetAddress = { ...ghHost, scope: 'GhDocument', documentId };
const ghComponent: TargetAddress = { ...ghHost, scope: 'GhComponent', documentId, componentId: 'component-one' };
function surface(target: TargetAddress, operations = catalogOperations(), preference: ExecutionToolSurface['preference'] = 'auto'): ExecutionToolSurface {
  return { target, targetRef: 'ref', preference, discovery: {
    targets: { deviceId: device, observedAt: '2026-09-30T07:26:00.000Z', completeness: 'complete', targets: [ghHost, ghDocument, ghComponent].map(entry => ({ target: entry, availability: 'Ready', displayName: entry.scope, observation: { state: 'available', observedAt: null } })) },
    capabilities: { deviceId: device, catalogHash: 'sha256:' + 'c'.repeat(64), observedAt: '2026-09-30T07:26:00.000Z', completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', operations, codeLanes: ['GhCode'], supportsHostContinuation: false },
  } };
}

test('D20 a GhCode focus on a GH document still returns the requested native document operations', () => {
  const selection = executionToolSelection(surface(ghDocument), ['gh_get_component_info', 'gh_capture_preview'], { codeLane: 'GhCode' });
  assert.equal(selection.reason, 'ready');
  assert.deepEqual(selection.operations.map(operation => operation.name).sort(), ['gh_capture_preview', 'gh_get_component_info']);
  assert.deepEqual(selection.unobservedNames, []);
  assert.equal(selection.codeLaneRequiredScope, 'GhComponent');
  assert.deepEqual(selection.candidateTargets, [ghComponent], 'the code lane names its component candidates');
  assert.match(selection.nextStep!, /component/);
  assert.ok(selection.parameters, 'an executable schema is returned');
  assert.deepEqual(selection.codeLanes, [], 'GhCode itself still needs a component target');
});

test('D20 without requested document operations a GhCode focus still asks for a component target', () => {
  const selection = executionToolSelection(surface(ghDocument), [], { codeLane: 'GhCode' });
  assert.equal(selection.reason, 'component_required'); assert.equal(selection.requiredScope, 'GhComponent');
});

test('D20/D21 replay run 2b65b942 07:26: only the invented name is unobserved, with a close suggestion', () => {
  const selection = executionToolSelection(surface(ghDocument), ['gh_capture_canvas', 'gh_get_canvas_state', 'gh_save_document', 'gh_save_document_as'], { codeLane: 'GhCode' });
  assert.deepEqual(selection.operations.map(operation => operation.name).sort(), ['gh_get_canvas_state', 'gh_save_document', 'gh_save_document_as']);
  assert.deepEqual(selection.unobservedNames, ['gh_capture_canvas']);
  // The shared verb (capture) outranks the closer gh_clear_canvas (edit distance 5 against 6).
  assert.deepEqual(selection.suggestions, { gh_capture_canvas: ['gh_capture_preview', 'gh_clear_canvas'] });
});

test('D20 replay of the 2b65b942 and 70ae6b21 discover sequences never reports catalog names as unobserved', () => {
  // [targetRef, operationNames, codeLane] per aimo_discover call; the focus is sticky like pi.ts (names replace, codeLane stays).
  const targets: Record<string, TargetAddress> = { document: ghDocument, component: ghComponent, host: ghHost };
  const sequences: [string, string[] | undefined, 'GhCode' | undefined][][] = [
    [ // run 2b65b942 (conversation ad197422), 07:14–07:30
      ['component', undefined, 'GhCode'], ['component', undefined, 'GhCode'], ['component', ['gh_capture_canvas', 'gh_get_document_info', 'gh_save_document'], 'GhCode'],
      ['document', undefined, undefined], ['document', ['gh_save_document', 'gh_save_document_as', 'gh_get_canvas_state', 'gh_capture_canvas'], undefined],
    ],
    [ // incident 70ae6b21, 08:22–09:52
      ['component', ['gh_get_component_info', 'gh_get_parameter_value', 'gh_set_parameter_value', 'gh_prepare_preview', 'gh_capture_preview', 'gh_save_document_as'], 'GhCode'],
      ['component', undefined, 'GhCode'],
      ['document', ['gh_get_component_info', 'gh_get_parameter_value', 'gh_set_parameter_value', 'gh_prepare_preview', 'gh_capture_preview', 'gh_save_document_as'], undefined],
      ['document', ['gh_get_component_info', 'gh_get_parameter_value'], undefined],
      ['document', ['gh_get_component_info', 'gh_get_parameter_value', 'gh_capture_preview', 'gh_save_document_as', 'gh_get_document_info', 'gh_prepare_preview'], undefined],
      ['component', ['gh_get_component_info', 'gh_get_parameter_value', 'gh_capture_preview'], undefined],
    ],
  ];
  const catalogNames = new Set(OBSERVED.map(([name]) => name));
  for (const sequence of sequences) {
    let names: string[] = []; let codeLane: 'GhCode' | undefined;
    for (const [ref, operationNames, lane] of sequence) {
      if (operationNames) names = [...operationNames].sort();
      if (lane) codeLane = lane;
      const selection = executionToolSelection(surface(targets[ref]!), names, { codeLane });
      assert.ok(selection.unobservedNames.every(name => !catalogNames.has(name)), `${ref} ${names}: ${selection.unobservedNames}`);
      if (ref === 'document' && names.some(name => catalogNames.has(name))) assert.ok(selection.operations.length, 'document operations are returned on the document');
      if (ref === 'component') for (const name of names.filter(name => catalogNames.has(name))) assert.ok(selection.scopeMismatchNames?.includes(name), name + ' exists at document scope');
    }
  }
});

test('D20 names observed at another scope are scope mismatches, not unobserved', () => {
  const host = executionToolSelection(surface(ghHost), ['gh_save_document', 'gh_invented']);
  assert.equal(host.reason, 'document_required');
  assert.deepEqual(host.scopeMismatchNames, ['gh_save_document']);
  assert.deepEqual(host.unobservedNames, ['gh_invented']);
});

test('D21 edit distance and suggestion bounds', () => {
  assert.equal(editDistance('gh_capture_canvas', 'gh_capture_preview'), 6);
  assert.deepEqual(closeOperationNames(['gh_save_doc'], ['gh_save_document', 'gh_save_document_as', 'x']), { gh_save_doc: ['gh_save_document'] });
  assert.deepEqual(closeOperationNames(['zz'], ['gh_save_document']), {});
  assert.deepEqual(operationTokens('gh_capture_preview').verb, 'capture');
  assert.deepEqual(operationTokens('capture_viewport').verb, 'capture');
  // Shared tokens rank before distance: gh_get_wire_graph (4 incl. verb, distance 5) before gh_set_graph (2, distance 1).
  assert.deepEqual(closeOperationNames(['gh_get_graph'], ['gh_get_wire_graph', 'gh_set_graph']), { gh_get_graph: ['gh_get_wire_graph', 'gh_set_graph'] });
  // A shared verb admits distance 6 for an 11-character name (limit 6.6); without it the limit stays 5.5.
  assert.deepEqual(closeOperationNames(['gh_get_info'], ['gh_get_graph_info', 'gh_put_graph_info']), { gh_get_info: ['gh_get_graph_info'] });
});

/** Park–Miller, as in worker-property-fixture.ts. */
function random(seed: number) {
  let state = seed % 2147483647 || 1;
  const next = () => (state = state * 16807 % 2147483647) / 2147483647;
  for (let index = 0; index < 4; index++) next();
  return { int: (n: number) => Math.floor(next() * n), pick: <T>(values: readonly T[]): T => values[Math.floor(next() * values.length)]!, chance: (p: number) => next() < p };
}

test('1.13/1.14 property: unobserved names never include names the catalog serves on the target; suggestions stay applicable and close', () => {
  const pool = [...new Set(OBSERVED.map(([name]) => name)), 'draw', 'get_document_summary', 'capture_viewport', 'run_command', 'execute_rhinoscript_python_code'];
  const invented = ['gh_capture_canvas', 'gh_get_canvas_screenshot', 'gh_list_objects', 'gh_save', 'capture', 'zzz', 'gh_get_component_details'];
  const scopes: OperationCapability['scope'][] = ['Host', 'RhinoDocument', 'GhDocument', 'GhComponent'];
  let checked = 0, suggested = 0;
  for (const seed of [7, 29, 211, 1031, 4127, 16487, 65581, 262193]) {
    const rng = random(seed);
    for (let round = 0; round < 80; round++) {
      const seen = new Set<string>();
      const operations: OperationCapability[] = [];
      for (let index = rng.int(50); index > 0; index--) {
        const source = rng.chance(.85) ? 'host' as const : 'router' as const;
        const operation: OperationCapability = { name: rng.pick(pool), version: '1.0.' + rng.int(2), source, scope: source === 'router' ? rng.pick(['Host', 'GhDocument'] as const) : rng.pick(scopes), targetKind: rng.pick(['Rhino', 'Grasshopper', 'Any'] as const),
          mutability: rng.pick(['read_only', 'mutating'] as const), fileParameterPointers: [], description: 'd', parameterSchema: { type: 'object', properties: { Code: { type: 'string' }, HumanRequestedPython: { type: 'boolean' } } } };
        const identity = [operation.source, operation.scope, operation.name, operation.version].join('|');
        if (!seen.has(identity)) { seen.add(identity); operations.push(operation); }
      }
      const kind = rng.pick(['Rhino', 'Grasshopper'] as const);
      const scope = rng.pick(scopes);
      const target: TargetAddress = rng.chance(.1) ? { kind: 'router_local', deviceId: device }
        : scope === 'Host' ? { kind: 'host_selector', deviceId: device, hostInstanceId: host, targetKind: kind, scope }
        : scope === 'GhComponent' ? { kind: 'host_selector', deviceId: device, hostInstanceId: host, targetKind: 'Grasshopper', scope, documentId, componentId: 'component-one' }
        : { kind: 'host_selector', deviceId: device, hostInstanceId: host, targetKind: scope === 'GhDocument' ? 'Grasshopper' : 'Rhino', scope, documentId } as TargetAddress;
      const view = surface(target, operations, rng.pick(['auto', 'auto', 'operation', 'csharp', 'python'] as const));
      view.discovery!.targets.targets.push({ target, availability: 'Ready', displayName: 't', observation: { state: 'available', observedAt: null } });
      view.discovery!.capabilities.codeLanes = rng.pick([[], ['GhCode'], ['CSharpCode'], ['CSharpCode', 'GhCode']] as const).slice();
      const names = [...new Set(Array.from({ length: rng.int(8) }, () => rng.chance(.7) ? rng.pick(pool) : rng.pick(invented)))];
      const focus = rng.pick([{}, { codeLane: 'GhCode' as const }, { codeLane: 'CSharpCode' as const }, { composeAction: 'ComponentScaffold' as const }, { composeAction: 'ComponentApply' as const }]);
      const selection = executionToolSelection(view, names, focus);
      const context = `seed ${seed} round ${round} ${JSON.stringify({ target: target.kind === 'router_local' ? 'router' : [target.targetKind, target.scope], focus, preference: view.preference, reason: selection.reason })}`;
      const matching = new Set(operations.filter(operation => operationMatchesTarget(operation, target)).map(operation => operation.name));
      const applicable = new Set(operations.filter(operation => operationMatchesTarget(operation, target) && !AGENT_BLOCKED_OPERATIONS.has(operation.name)).map(operation => operation.name));
      assert.deepEqual(selection.unobservedNames.filter(name => matching.has(name)), [], context);
      assert.deepEqual((selection.scopeMismatchNames ?? []).filter(name => selection.unobservedNames.includes(name)), [], context);
      for (const [name, candidates] of Object.entries(selection.suggestions ?? {})) {
        suggested++;
        assert.ok(selection.unobservedNames.includes(name), context + ': suggestion for an unobserved name');
        assert.ok(candidates.length >= 1 && candidates.length <= 3, context);
        const requested = operationTokens(name);
        const rank = (candidate: string) => {
          const offered = operationTokens(candidate), sameVerb = requested.verb === offered.verb;
          return { sameVerb, shared: [...requested.tokens].filter(token => offered.tokens.has(token)).length + (sameVerb ? 1 : 0), distance: editDistance(name, candidate) };
        };
        const ranks = candidates.map(rank);
        for (const [index, candidate] of candidates.entries()) {
          const { sameVerb, shared, distance } = ranks[index]!;
          assert.ok(applicable.has(candidate), context + ': ' + candidate + ' applies to the target');
          assert.ok(distance <= name.length / 2 || sameVerb && distance <= name.length * 0.6, context + ': ' + candidate + ' is close');
          if (index) { const previous = ranks[index - 1]!; assert.ok(previous.shared > shared || previous.shared === shared && (previous.distance < distance || previous.distance === distance && candidates[index - 1]! < candidate), context + ': ranked'); }
        }
        // Nothing better was left out: every excluded applicable candidate ranks no higher than the last one kept.
        if (candidates.length === 3) for (const other of applicable) if (other !== name && !candidates.includes(other)) {
          const o = rank(other), last = ranks[2]!;
          if (o.distance <= name.length / 2 || o.sameVerb && o.distance <= name.length * 0.6) assert.ok(o.shared < last.shared || o.shared === last.shared && (o.distance > last.distance || o.distance === last.distance && other > candidates[2]!), context + ': ' + other + ' outranks a kept suggestion');
        }
      }
      checked++;
    }
  }
  assert.ok(checked === 640 && suggested > 20, `suggestions exercised (${suggested})`);
});
