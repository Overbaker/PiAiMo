// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import type { OperationCapability, TargetAddress } from '@aimo/contracts';
import { executionToolSelection, findExecutionOperation, summarizeDiscovery } from '../src/execution-tools.js';
import type { ExecutionToolSurface } from '../src/execution-tools.js';
import { digest, id, now } from '../src/store.js';

const target: TargetAddress = { kind: 'host_selector', deviceId: id(), hostInstanceId: id(), targetKind: 'Rhino', scope: 'RhinoDocument', documentId: id() };
const typed: OperationCapability = { name: 'draw', version: '1.0.0', source: 'host', targetKind: 'Rhino', scope: 'RhinoDocument', description: 'Observed drawing operation', fileParameterPointers: [], parameterSchema: { type: 'object', properties: { Width: { type: 'number', minimum: 1 } }, required: ['Width'], additionalProperties: false } };
const python: OperationCapability = { ...typed, name: 'execute_rhinoscript_python_code', version: '2.0.0', parameterSchema: { type: 'object', properties: { Code: { type: 'string' }, HumanRequestedPython: { type: 'boolean' } }, required: ['Code', 'HumanRequestedPython'], additionalProperties: false } };
const router: OperationCapability = { ...typed, source: 'router', targetKind: 'Any', scope: 'Host', parameterSchema: { type: 'object', properties: { Path: { type: 'string' } }, required: ['Path'], additionalProperties: false } };
function surface(): ExecutionToolSurface {
  return { target, preference: 'auto', discovery: {
    targets: { deviceId: target.deviceId, observedAt: now(), completeness: 'complete', targets: [{ target, availability: 'Ready', displayName: 'Exact document', observation: { state: 'available', observedAt: now() } }] },
    capabilities: { deviceId: target.deviceId, observedAt: now(), completeness: 'partial', catalogHash: digest([typed, python, router]), routerStatus: 'Ready', hostStatus: 'Ready', operations: [router, typed, python], codeLanes: ['CSharpCode'], supportsHostContinuation: false },
  } };
}
function validator(value: ExecutionToolSurface, names: string[] = []) {
  const selection = executionToolSelection(value, names); assert.ok(selection.parameters);
  const ajv = new Ajv2020({ strict: false }); addFormats(ajv); return ajv.compile(selection.parameters);
}
const argumentsFor = (name = typed.name, version = typed.version, parameters: Record<string, unknown> = { Width: 2 }) => ({ operationOrCode: { kind: 'operation', name, version, parameters }, inputBindings: [] });
const code = (lane = 'CSharpCode') => ({ operationOrCode: { kind: 'code', lane, codeArtifactRef: { artifactId: id(), version: 1 } }, inputBindings: [] });

test('partial discovery exposes only selected exact host operations and preserves current parameter constraints', () => {
  const view = surface();
  const selection = executionToolSelection(view, ['draw', 'not_observed']);
  assert.deepEqual(selection.operations, [typed]); assert.deepEqual(selection.unobservedNames, ['not_observed']);
  assert.equal(selection.reason, 'ready');
  const validate = validator(view, ['draw']);
  assert.equal(validate(argumentsFor()), true);
  assert.equal(validate(argumentsFor('draw', '1.0.0', { Path: 'router-only' })), false);
  assert.equal(validate(argumentsFor('draw', '2.0.0')), false);
  assert.equal(validate(argumentsFor('draw', '1.0.0', { Width: 0 })), false);
  assert.deepEqual(findExecutionOperation(view.discovery!.capabilities, target, 'draw', '1.0.0'), typed);
});

test('agent schemas exclude command macros from single and sequence calls while preserving dedicated operations and C#', () => {
  const view = surface();
  view.discovery!.capabilities.operations.push({ ...typed, name: 'run_command' });
  const onlyMacro = executionToolSelection(view, ['run_command']);
  assert.equal(onlyMacro.parameters, undefined);
  assert.deepEqual(onlyMacro.blockedOperationNames, ['run_command']);
  assert.deepEqual(onlyMacro.unobservedNames, []);
  assert.match(onlyMacro.nextStep!, /C# lane/);
  const selection = executionToolSelection(view, ['draw', 'run_command'], { codeLane: 'CSharpCode' });
  assert.deepEqual(selection.operations, [typed]);
  assert.deepEqual(selection.codeLanes, ['CSharpCode']);
  const ajv = new Ajv2020({ strict: false }); addFormats(ajv);
  const validate = ajv.compile(selection.parameters!);
  assert.equal(validate(argumentsFor()), true);
  assert.equal(validate(code()), true);
  assert.equal(validate(argumentsFor('run_command')), false);
  assert.equal(validate({ operationOrCode: { kind: 'sequence', steps: [argumentsFor().operationOrCode, argumentsFor('run_command').operationOrCode] }, inputBindings: [] }), false);
  assert.ok(findExecutionOperation(view.discovery!.capabilities, target, 'run_command', '1.0.0'), 'Native capability remains discoverable');
});

test('Router-local targeting selects the Router catalog even when host names and versions collide', () => {
  const view = surface(); view.target = { kind: 'router_local', deviceId: target.deviceId };
  const validate = validator(view, ['draw']);
  assert.equal(validate(argumentsFor('draw', '1.0.0', { Path: 'managed-input' })), true);
  assert.equal(validate(argumentsFor()), false); assert.equal(validate(code()), false);
  assert.deepEqual(findExecutionOperation(view.discovery!.capabilities, view.target, 'draw', '1.0.0'), router);
  view.discovery!.capabilities.operations = [{ ...router, scope: 'GhDocument' }];
  assert.equal(findExecutionOperation(view.discovery!.capabilities, view.target, 'draw', '1.0.0'), undefined, 'Router-local operations require Host scope');
  assert.equal(executionToolSelection(view, ['draw']).parameters, undefined, 'a wrong-scope Router observation cannot enable execution');
});

test('explicit language preferences expose C# or the observed Python escape hatch without replacing the user choice', () => {
  const view = surface(); view.preference = 'csharp';
  const csharp = validator(view, ['draw']);
  assert.equal(csharp(code()), true); assert.equal(csharp(argumentsFor()), false);
  view.preference = 'python';
  const py = validator(view, ['draw']);
  assert.equal(py(argumentsFor(python.name, python.version, { Code: 'print(1)', HumanRequestedPython: true })), true);
  assert.equal(py(argumentsFor(python.name, python.version, { Code: 'print(1)', HumanRequestedPython: false })), false);
  assert.equal(py(argumentsFor(python.name, '1.0.0', { Code: 'print(1)' })), false);
  assert.equal(py(code()), false); assert.equal(py(argumentsFor()), false);
});

test('GH C# and unknown capabilities never stand in for an explicitly requested unavailable Python path', () => {
  const view = surface();
  const gh: TargetAddress = { kind: 'host_selector', deviceId: target.deviceId, hostInstanceId: id(), targetKind: 'Grasshopper', scope: 'GhComponent', documentId: id(), componentId: id() };
  view.target = gh; view.preference = 'python';
  view.discovery!.targets.targets = [{ target: { kind: 'host_selector', deviceId: gh.deviceId, hostInstanceId: gh.hostInstanceId, targetKind: 'Grasshopper', scope: 'GhDocument', documentId: gh.documentId }, availability: 'Ready', displayName: 'GH document', observation: { state: 'available', observedAt: now() } }];
  view.discovery!.capabilities.codeLanes = ['GhCode'];
  assert.equal(executionToolSelection(view, []).reason, 'language_unavailable');
  assert.equal(executionToolSelection(view, []).parameters, undefined);
  view.discovery!.capabilities.completeness = 'unknown';
  assert.equal(executionToolSelection(view, ['anything']).reason, 'capabilities_unknown');
});

test('GH code at host and document scope identifies the missing target level with observed candidates', () => {
  const view = surface();
  const host = { kind: 'host_selector' as const, deviceId: target.deviceId, hostInstanceId: id(), targetKind: 'Grasshopper' as const, scope: 'Host' as const };
  const doc = { ...host, scope: 'GhDocument' as const, documentId: id() };
  view.target = host; view.discovery!.capabilities.codeLanes = ['GhCode'];
  view.discovery!.targets.targets = [host, doc].map(target => ({ target, availability: 'Ready', displayName: 'GH', observation: { state: 'available', observedAt: now() } }));
  const missingDoc = executionToolSelection(view, [], { codeLane: 'GhCode' });
  assert.equal(missingDoc.reason, 'document_required'); assert.deepEqual(missingDoc.candidateTargets, [doc]); assert.equal(missingDoc.parameters, undefined);
  view.target = doc;
  const missingComponent = executionToolSelection(view, [], { codeLane: 'GhCode' });
  assert.equal(missingComponent.reason, 'component_required'); assert.equal(missingComponent.requiredScope, 'GhComponent');
  assert.match(missingComponent.nextStep!, /Scaffold.*code only/);
});

test('a recorded handle keeps single-call support but does not advertise a sequence that cannot carry that handle', () => {
  const view = surface(); view.preference = 'csharp';
  view.target = { kind: 'host_handle', deviceId: target.deviceId, opaqueHandle: 'aimo:rhino/existing', metadata: { hostInstanceId: target.hostInstanceId, targetKind: 'Rhino', scope: 'RhinoDocument', documentId: target.documentId } };
  const validate = validator(view, ['draw']); assert.equal(validate(code()), true);
  assert.equal(validate({ operationOrCode: { kind: 'sequence', steps: [code().operationOrCode], onFailure: 'Abort' }, inputBindings: [] }), false);
});

test('catalog summaries omit all parameter bodies without mutating the authoritative observation', () => {
  const view = surface(); const original = JSON.stringify(view.discovery);
  const summarized = summarizeDiscovery({ observations: [view.discovery], selectedTarget: target });
  assert.doesNotMatch(JSON.stringify(summarized), /parameterSchema|resultSchema/);
  assert.equal(JSON.stringify(view.discovery), original);
});

test('duplicate exact source/scope/name/version identities fail explicitly instead of choosing the first schema', () => {
  const view = surface(); view.discovery!.capabilities.operations.push({ ...typed, description: 'Conflicting second entry' });
  assert.throws(() => findExecutionOperation(view.discovery!.capabilities, target, typed.name, typed.version), /operation_identity_ambiguous/);
  assert.throws(() => executionToolSelection(view, ['draw']), /operation_identity_ambiguous/);
});

test('oversized task selections require a smaller focus instead of silently dropping requested operation schemas', () => {
  const view = surface();
  const properties = Object.fromEntries(Array.from({ length: 100 }, (_, index) => ['Property' + index, { type: 'string', minLength: 1, maxLength: 65536 }]));
  view.discovery!.capabilities.operations = Array.from({ length: 16 }, (_, index) => ({ ...typed, name: 'operation_' + index, parameterSchema: { type: 'object', properties, additionalProperties: false } }));
  const names = view.discovery!.capabilities.operations.map(operation => operation.name);
  const selection = executionToolSelection(view, names);
  assert.equal(selection.reason, 'selection_too_large'); assert.equal(selection.parameters, undefined);
  assert.equal(selection.operations.length, 16, 'the response retains every requested identity so the caller can narrow explicitly');
  assert.equal(executionToolSelection(view, [names[0]!]).reason, 'ready');
});

for (const version of ['1.1.0', '1.2.0']) test(`GH preview preparation uses advertised ${version} in language-constrained tool schemas and visual policy`, async () => {
  const { isTrustedViewPreparation } = await import('../src/visual-policy.js');
  const gh: TargetAddress = { kind: 'host_selector', deviceId: target.deviceId, hostInstanceId: id(), targetKind: 'Grasshopper', scope: 'GhDocument', documentId: id() };
  const preparation: OperationCapability = { ...typed, name: 'gh_prepare_preview', version, targetKind: 'Grasshopper', scope: 'GhDocument', mutability: 'mutating', parameterSchema: { type: 'object', properties: {}, additionalProperties: false } };
  const capture: OperationCapability = { ...preparation, name: 'capture_viewport', version: '1.1.0', mutability: 'read_only' };
  const view = surface(); view.target = gh; view.preference = 'csharp';
  view.discovery!.targets.targets = [{ target: gh, availability: 'Ready', displayName: 'GH', observation: { state: 'available', observedAt: now() } }];
  Object.assign(view.discovery!.capabilities, { operations: [preparation, capture], completeness: 'complete', codeLanes: ['GhCode'] });
  const selection = executionToolSelection(view, ['gh_prepare_preview']);
  assert.deepEqual(selection.operations, [preparation]);
  const validate = validator(view, ['gh_prepare_preview']);
  assert.equal(validate(argumentsFor(preparation.name, version, {})), true);
  const other = version === '1.1.0' ? '1.2.0' : '1.1.0';
  assert.equal(validate(argumentsFor(preparation.name, other, {})), false);
  const call = { kind: 'operation' as const, name: preparation.name, version, parameters: {} };
  assert.equal(isTrustedViewPreparation(call, gh, view.discovery!.capabilities), true);
  assert.equal(isTrustedViewPreparation({ ...call, version: other }, gh, view.discovery!.capabilities), false);
  assert.equal(isTrustedViewPreparation({ ...call, version: '1.3.0' }), false);
  assert.equal(isTrustedViewPreparation({ kind: 'sequence', onFailure: 'Abort', steps: [call, { kind: 'operation', name: capture.name, version: capture.version, parameters: {} }] }, gh, view.discovery!.capabilities), true);
});
