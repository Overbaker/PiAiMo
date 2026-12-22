// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { assertContract, assertSchema, canonicalJson, executionDigest, getSchema, parseJson, protocolProvenance, routeRegistry, schemas } from '../src/index.js';
import type { ExecutionResult, ExecutionSubmit, SchemaName } from '../src/index.js';

interface Fixture { name: string; schema: SchemaName; value: unknown; description: string }
const fixturePath = new URL('../protocol/fixtures.json', import.meta.url);
const fixtures = JSON.parse(await readFile(fixturePath, 'utf8')) as {
  valid: Fixture[];
  invalid: Fixture[];
  digestVectors: { name: string; input: ExecutionSubmit; expectedDigest: string }[];
};

for (const fixture of fixtures.valid) {
  test('valid protocol fixture: ' + fixture.name, () => {
    assert.doesNotThrow(() => assertContract(fixture.schema, fixture.value), fixture.description);
  });
}
for (const fixture of fixtures.invalid) {
  test('invalid protocol fixture: ' + fixture.name, () => {
    assert.throws(() => assertContract(fixture.schema, fixture.value), fixture.description);
  });
}

test('strict JSON reader rejects duplicate decoded keys at every depth', () => {
  for (const text of ['{"a":1,"a":2}', '{"x":[{"a":1,"\\u0061":2}]}']) assert.throws(() => parseJson(text), /Duplicate/);
  assert.deepEqual(parseJson('{"a": [1, {"b": true}], "c":null}'), { a: [1, { b: true }], c: null });
});

test('strict JSON reader rejects invalid numbers, syntax, prototype keys and surrogates', () => {
  for (const text of ['1e999', 'NaN', 'Infinity', '01', '-01', '[1,]', '{"a":1,}', 'true false', '//comment\n1', '{"__proto__":{}}', '{"a":{"constructor":{}}}', '"\\ud800"', '"\\udc00"']) {
    assert.throws(() => parseJson(text), undefined, text);
  }
  assert.equal(parseJson('"\\ud83d\\ude80"'), '🚀');
  assert.equal(parseJson('1.25e2'), 125);
});

test('strict JSON reader applies byte, depth, node and string limits', () => {
  assert.throws(() => parseJson('"中文"', { maxBytes: 5 }), /byte limit/);
  assert.throws(() => parseJson('[[[1]]]', { maxDepth: 2 }), /structural/);
  assert.throws(() => parseJson('[1,2,3]', { maxNodes: 3 }), /structural/);
  assert.throws(() => parseJson('"abc"', { maxStringLength: 2 }), /string/);
  assert.throws(() => parseJson('{}', { maxDepth: 0 }), /limits/);
});

test('canonical JSON preserves arrays and rejects values ordinary JSON.stringify would silently change', () => {
  assert.equal(canonicalJson({ b: [2, 1], a: { z: -0, x: true } }), '{"a":{"x":true,"z":0},"b":[2,1]}');
  for (const value of [NaN, Infinity, undefined, BigInt(1), new Date(), [, 1], { a: undefined }, { get sideEffect() { throw new Error('getter should not run'); } }]) assert.throws(() => canonicalJson(value));
  const cyclic: Record<string, unknown> = {}; cyclic.self = cyclic;
  assert.throws(() => canonicalJson(cyclic), /Cyclic/);
  const polluted = Object.create({ injected: true }) as unknown;
  assert.throws(() => assertContract('JsonObject', polluted), /prototype/);
});

test('fixed execution digest vector is shared across reconnect and key ordering', async () => {
  for (const vector of fixtures.digestVectors) {
    assert.equal(await executionDigest(vector.input), vector.expectedDigest);
    const reversed = Object.fromEntries(Object.entries(vector.input).reverse()) as unknown as ExecutionSubmit;
    assert.equal(await executionDigest(reversed), vector.expectedDigest);
    assert.equal(await executionDigest({ ...vector.input, requestDigest: 'sha256:' + 'f'.repeat(64) }), vector.expectedDigest);
    for (const field of ['projectId', 'conversationId', 'agentId', 'executionId', 'runId'] as const) {
      assert.notEqual(await executionDigest({ ...vector.input, [field]: vector.input[field] + '.changed' }), vector.expectedDigest, field);
    }
    assert.notEqual(await executionDigest({ ...vector.input, deadlineUtc: '2026-09-05T12:06:00.000Z' }), vector.expectedDigest);
    assert.notEqual(await executionDigest({ ...vector.input, operationOrCode: { kind: 'operation', name: 'router_status', version: '1.0.0', parameters: { items: [1, 2] } } }), await executionDigest({ ...vector.input, operationOrCode: { kind: 'operation', name: 'router_status', version: '1.0.0', parameters: { items: [2, 1] } } }));
    await assert.rejects(() => executionDigest({ ...vector.input, connectionEpoch: 'epoch.changed' } as ExecutionSubmit), /Invalid ExecutionSubmit/);
  }
});

test('result evidence and report must agree and cannot elevate a cancellation ACK', () => {
  const result = structuredClone(fixtures.valid.find((fixture) => fixture.name === 'H5-router-local-no-host')!.value) as ExecutionResult;
  assert.throws(() => assertContract('ExecutionResult', { ...result, sourceEvidence: 'unresolved' }));
  assert.throws(() => assertContract('ExecutionResult', { ...result, sourceEvidence: 'not_dispatched' }));
  assert.throws(() => assertContract('ExecutionResult', { ...result, sourceEvidence: 'router_query' }));
  assert.throws(() => assertContract('ExecutionResult', { ...result, snapshot: { ...result.snapshot, outcome: 'cancelled' } }), /must match/);
  assert.throws(() => assertContract('ExecutionResult', { ...result, report: null }), /requires a sanitized report/);
});

test('code binding cannot substitute another artifact or attach to an operation', () => {
  const submit = fixtures.digestVectors[0]!.input;
  assert.throws(() => assertContract('ExecutionSubmit', { ...submit, inputBindings: [{ artifactRef: { artifactId: 'artifact.one', version: 1 }, slot: { kind: 'code' } }] }), /code step/);
  assert.throws(() => assertContract('ExecutionSubmit', { ...submit, inputBindings: [{ artifactRef: { artifactId: 'artifact.one', version: 1 }, slot: { kind: 'parameter', pointer: '/file', stepIndex: 0 } }] }), /sequence/);
  const binding = { artifactRef: { artifactId: 'artifact.one', version: 1 }, slot: { kind: 'parameter', pointer: '/file' } };
  assert.throws(() => assertContract('ExecutionSubmit', { ...submit, inputBindings: [binding, binding] }), /exactly one/);
});

test('public reports never expose diagnostic local paths or inline base64', () => {
  const result = fixtures.valid.find((fixture) => fixture.name === 'H5-router-local-no-host')!.value as ExecutionResult;
  for (const summary of ['at C:\\Users\\alice\\file.cs:12', '/home/aimo/private/report.txt', 'data:image/png;base64,aGVsbG8=']) {
    assert.throws(() => assertContract('ReportSummary', { ...result.report, summary }), /redact/);
  }
});

test('live catalog parameter schema is enforced and unsupported keywords fail closed', () => {
  const schema = { type: 'object', properties: { radius: { type: 'number', minimum: 1 } }, required: ['radius'], additionalProperties: false };
  assert.deepEqual(assertSchema(schema, { radius: 3 }), { radius: 3 });
  assert.throws(() => assertSchema(schema, { radius: 0 }));
  assert.throws(() => assertSchema(schema, { radius: 2, injected: true }));
  assert.throws(() => assertSchema({ ...schema, unknownAuthorizationKeyword: true }, { radius: 3 }), /unsupported/);
  assert.throws(() => assertSchema({ $ref: 'https://untrusted.invalid/schema.json' }, {}), /unsupported/);
});

test('all OpenAPI routes bind concrete canonical request and response DTOs', () => {
  const seen = new Set<string>();
  for (const route of routeRegistry) {
    assert.ok(!seen.has(route.operationId)); seen.add(route.operationId);
    for (const name of [route.requestSchema, route.responseSchema]) if (name && name !== 'binary') assert.ok(Object.hasOwn(schemas, name), name);
  }
  assert.equal(routeRegistry.length, 186); // Includes project folder authorization (6), account usage (1), scoped runtime/MCP/storyboard (6), design projections (3), intent scope suggestion (1, aimo-intent-constraints), the human anchor publish route (1, aimo-anchor-entities),  document versions (1, aimo-document-lineage), target recovery (1, stale-target-continuation), project settings (1, task-completion-ux), the experience libraries (6, aimo-automatic-experience-libraries), canvas model generation list/start/dismiss/advice (4, canvas 11.8), execution notice actions (1), continuation fact pages (1), B3 projection (2), V2 analysis (9), C2 build evidence (2), DW-B runtime status (6), F1 run controls (1), the link_purpose suggestion (1), native module interface/open/binding (4), published-version freeze (1), the WS4.1 project OpenSpec/file reads (4), GH anchor records (3, host-integration 1.2), design representations/annotations (4, DW 5.3) and their listings (2, canvas representation panel), advisory review/read waiver actions (2, durable sole runtime).
  for (const operation of ['listDesignGhAnchors', 'recordDesignGhAnchor', 'rebindDesignGhAnchor']) assert.equal(routeRegistry.find(route => route.operationId === operation)?.auth, 'session');
  for (const operation of ['listDesignGhAnchors', 'recordDesignGhAnchor', 'rebindDesignGhAnchor']) assert.equal(routeRegistry.find(route => route.operationId === operation)?.auth, 'session');
  assert.deepEqual((({ path, method, auth }) => ({ path, method, auth }))(routeRegistry.find(route => route.operationId === 'listDesignDocumentVersions')!), { path: '/api/v1/design-resources/{id}/versions', method: 'GET', auth: 'session' });
  for (const operation of ['getDesignVerification', 'getDesignStoryboard', 'getDesignEvidence']) {
    const route = routeRegistry.find(route => route.operationId === operation);
    assert.equal(route?.method, 'GET'); assert.equal(route?.auth, 'session');
  }
  const diagnostics = routeRegistry.find(route => route.operationId === 'getRunDiagnostics');
  assert.equal(diagnostics?.path, '/api/v1/runs/{id}/diagnostics');
  assert.equal(diagnostics?.auth, 'session');
  assert.equal(diagnostics?.responseSchema, 'RunDiagnostics');
  for (const operation of ['getWorkerModels', 'controlWorker', 'listKnowledge', 'enqueueKnowledge', 'searchKnowledge', 'getKnowledgeJob', 'removeKnowledge']) assert.ok(seen.has(operation));
  for (const operation of ['getWorkingSet', 'updateWorkingSet', 'proposeWorkingSet', 'decideWorkingSet']) assert.ok(seen.has(operation));
  for (const operation of ['closeTracking', 'closeTransfer']) assert.ok(seen.has(operation));
  const targetRecovery = routeRegistry.find(route => route.operationId === 'resolveTargetRecovery');
  assert.equal(targetRecovery?.path, '/api/v1/runs/{id}/target-recovery'); assert.equal(targetRecovery?.auth, 'session'); assert.equal(targetRecovery?.requestSchema, 'TargetRecoveryRequest'); assert.equal(targetRecovery?.responseSchema, 'Run');
  assert.ok(seen.has('executeCanvasDocumentAction'));
  const removeRelation = routeRegistry.find(route => route.operationId === 'removeDesignGraphRelation');
  assert.equal(removeRelation?.auth, 'session'); assert.equal(removeRelation?.requestSchema, 'DesignGraphRelationRemove'); assert.equal(removeRelation?.responseSchema, 'DesignResourceGraph');
  const rerunWorkflow = routeRegistry.find(route => route.operationId === 'rerunDesignWorkflow');
  assert.equal(rerunWorkflow?.method, 'POST');
  assert.equal(rerunWorkflow?.path, '/api/v1/design-workflow-runs/rerun');
  assert.equal(rerunWorkflow?.auth, 'session');
  assert.equal(rerunWorkflow?.requestSchema, 'DesignWorkflowPartialRerunSubmit');
  assert.equal(rerunWorkflow?.responseSchema, 'DesignWorkflowRun');
  const nativeReturn = routeRegistry.find(route => route.operationId === 'publishDesignNativeModuleReturn');
  assert.equal(nativeReturn?.method, 'POST');
  assert.equal(nativeReturn?.path, '/api/v1/design-modules/{id}/native-returns');
  assert.equal(nativeReturn?.auth, 'session');
  assert.equal(nativeReturn?.requestSchema, 'DesignNativeModuleReturn');
  assert.equal(nativeReturn?.responseSchema, 'DesignNativeModuleReturnReceipt');
  const nativeOrigin = routeRegistry.find(route => route.operationId === 'getDesignNativeModuleOrigin');
  assert.equal(nativeOrigin?.auth, 'session');
  assert.equal(nativeOrigin?.responseSchema, 'DesignNativeModuleOrigin');
  const nativeCreate = routeRegistry.find(route => route.operationId === 'createDesignNativeModule');
  assert.equal(nativeCreate?.auth, 'session');
  assert.equal(nativeCreate?.requestSchema, 'DesignNativeModuleCreate');
  assert.equal(nativeCreate?.responseSchema, 'DesignModuleView');
  for (const operation of ['mutateDesignResource', 'copyDesignResource']) assert.ok(seen.has(operation));
  for (const operation of ['createDesignWorkflow', 'publishDesignWorkflow', 'freezeDesignWorkflow', 'createDesignModule', 'getDesignResourceGraph']) {
    const route = routeRegistry.find(value => value.operationId === operation);
    assert.equal(route?.auth, 'session');
    assert.ok(route?.responseSchema?.startsWith('Design'));
  }
  assert.ok(routeRegistry.find((route) => route.operationId === 'submitRun')?.successStatus === 202);
  assert.ok(getSchema('RunIntent').$defs);
});

test('partial workflow rerun requests freeze exact inputs and bounded optional instance paths', () => {
  const request = {
    sourceWorkflowRunId: 'source-run',
    snapshotId: 'snapshot',
    bindingId: 'binding',
    boardId: 'board',
    expectedBoardRevision: 4,
    clientRequestId: 'rerun-request',
    fromInstancePaths: [['facade', 'analysis']],
  };
  assert.deepEqual(assertContract('DesignWorkflowPartialRerunSubmit', request), request);
  const { fromInstancePaths: _paths, ...withoutPaths } = request;
  assert.doesNotThrow(() => assertContract('DesignWorkflowPartialRerunSubmit', withoutPaths));
  assert.throws(() => assertContract('DesignWorkflowPartialRerunSubmit', { ...request, sourceWorkflowRunId: undefined }));
  assert.throws(() => assertContract('DesignWorkflowPartialRerunSubmit', { ...request, expectedBoardRevision: -1 }));
  assert.throws(() => assertContract('DesignWorkflowPartialRerunSubmit', { ...request, fromInstancePaths: [[]] }));
  assert.throws(() => assertContract('DesignWorkflowPartialRerunSubmit', { ...request, fromInstancePaths: Array.from({ length: 65 }, () => ['step']) }));
  assert.throws(() => assertContract('DesignWorkflowPartialRerunSubmit', { ...request, privileged: true }));
});

test('generated artifacts identify exact canonical source hashes', async () => {
  for (const source of Object.values(protocolProvenance)) {
    const bytes = await readFile(new URL('../../../' + source.source, import.meta.url));
    assert.equal('sha256:' + createHash('sha256').update(bytes).digest('hex'), source.contentHash);
  }
});

test('C# package build routes are strict compile-evidence APIs with no client compiler configuration', () => {
  const build = routeRegistry.find(route => route.operationId === 'buildDesignCodePackage');
  const read = routeRegistry.find(route => route.operationId === 'getDesignCodePackageBuild');
  assert.equal(build?.method, 'POST'); assert.equal(build?.auth, 'session');
  assert.equal(build?.path, '/api/v1/design-modules/{id}/versions/{version}/build');
  assert.equal(build?.requestSchema, 'DesignCodePackageBuildRequest');
  assert.equal(build?.responseSchema, 'DesignCodePackageBuildReport');
  assert.equal(read?.auth, 'session'); assert.equal(read?.method, 'GET');
  assert.equal(read?.path, '/api/v1/design-code-package-builds/{id}');
  assert.doesNotThrow(() => assertContract('DesignCodePackageBuildRequest', {}));
  for (const field of ['profileId', 'path', 'compiler', 'flags', 'environment']) assert.throws(() => assertContract('DesignCodePackageBuildRequest', { [field]: 'untrusted' }));
  const hash = 'sha256:' + 'a'.repeat(64);
  const report = { buildId: 'build', moduleRef: { moduleId: 'module', version: 1 }, moduleContentHash: hash, projectId: 'project', status: 'compiled', executionVerified: false, entry: 'Main.cs', sources: [{ path: 'Main.cs', artifactRef: { artifactId: 'source', version: 1 }, contentHash: hash }], profileId: 'provisioned', profileHash: hash, environment: { runtime: 'dotnet', runtimeVersion: '8.0.30', plugins: [] }, compiler: { version: '4.11', runtimeVersion: '8.0.30', contentHash: hash, dotnetHash: hash, targetFramework: 'net8.0' }, references: [{ name: 'System.Runtime', version: '8.0.0.0', contentHash: hash }], referenceSetHash: hash, diagnostics: '', exitCode: 0, assembly: { contentHash: hash, size: 3584 }, createdAt: '2026-09-22T12:00:00.000Z' };
  assert.doesNotThrow(() => assertContract('DesignCodePackageBuildReport', report));
  assert.throws(() => assertContract('DesignCodePackageBuildReport', { ...report, executionVerified: true }));
  assert.throws(() => assertContract('DesignCodePackageBuildReport', { ...report, status: 'failed', failure: 'compiler_diagnostics' }));
  const { assembly: _assembly, ...withoutAssembly } = report;
  assert.throws(() => assertContract('DesignCodePackageBuildReport', withoutAssembly));
  assert.doesNotThrow(() => assertContract('DesignCodePackageBuildReport', { ...withoutAssembly, status: 'failed', exitCode: 1, failure: 'compiler_diagnostics', diagnostics: 'CS0246 missing dependency' }));
});

test('document lineage keeps paths and metadata only, never file contents or content hashes', () => {
  // aimo-document-lineage 1.5: the cloud tracks documents by path; Rhino/GH bytes stay on the device.
  const forbidden = /^(bytes|content|contents|data|sha256|hash|contentHash|digest)$/i;
  for (const name of ['DeviceFileInfo', 'DesignDocumentStatus', 'DesignDocumentVersion', 'DesignDocumentVersionPage']) {
    const walk = (node: unknown): void => {
      if (!node || typeof node !== 'object') return;
      const properties = (node as { properties?: Record<string, unknown> }).properties ?? {};
      for (const key of Object.keys(properties)) assert.doesNotMatch(key, forbidden, `${name}.${key}`);
      for (const value of Object.values(node as Record<string, unknown>)) walk(value);
    };
    walk((schemas as Record<string, unknown>)[name]);
  }
});

test('intent scope exposes one strict read-only suggestion operation and bounded request/response DTOs', () => {
  const route = routeRegistry.find(route => route.operationId === 'suggestAnchorScope');
  assert.equal(route?.method, 'POST'); assert.equal(route?.auth, 'session');
  const target = { type: 'artifact.region', artifactRef: { artifactId: 'reference', version: 1 }, pageId: 'page-1', box: { x: 0, y: 0.2, w: 0.4, h: 0.5 } };
  const input = { kind: 'intent', target, text: '保持立面节奏' };
  assertContract('AnchorScopeSuggestionRequest', input);
  for (const invalid of [{ ...input, scope: 'turn' }, { ...input, text: 'x'.repeat(121) }, { ...input, target: { ...target, pageId: undefined } }, { ...input, target: { ...target, box: { ...target.box, w: 0 } } }])
    assert.throws(() => assertContract('AnchorScopeSuggestionRequest', invalid));
  const result = { scope: 'turn', reason: '仅本轮（默认）', fallback: true, reasonCode: 'timeout', suggestedAt: '2026-10-15T12:00:00.000Z' };
  assertContract('AnchorScopeSuggestion', result);
  assert.throws(() => assertContract('AnchorScopeSuggestion', { ...result, confidence: 1.1 }));
});
