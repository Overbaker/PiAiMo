// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { normalizeContext } from '@earendil-works/pi-ai/utils/transcript';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import type { AssistantMessage, Context, Model, Tool, ToolCall } from '@earendil-works/pi-ai';
import { stream as responsesStream } from '@earendil-works/pi-ai/api/openai-responses';
import type { DiscoveryResult, OperationCapability, TargetAddress } from '@aimo/contracts';
import { EmbeddedPi, bundleRef, loadBundle } from '../src/pi.js';
import type { PiCallbacks, PiSession } from '../src/pi.js';
import type { ExecutionToolSurface } from '../src/execution-tools.js';
import { requestFingerprinter } from '../src/request-fingerprint.js';
import { recordDiagnostic, requestCoverage, type RunMetrics } from '../src/workflow-metrics.js';
import { digest, id, now } from '../src/store.js';

/**
 * D6 / INCIDENT 70ae6b21: capability discovery must never rewrite model input already sent. The histories below are
 * synthetic; only the installed Pi converter (openai-responses with additional_tools deferral) is real.
 */
const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const providerId = 'aimo-execution-schema';
const modelId = 'capture';
const responsesModel = { id: 'responses-fixture', name: 'Responses fixture', api: 'openai-responses', provider: 'openai', baseUrl: 'http://127.0.0.1:1', reasoning: false, input: ['text'], cost: zeroCost, contextWindow: 131072, maxTokens: 1024, compat: { supportsAdditionalTools: true } } as unknown as Model<'openai-responses'>;

/** Runs the real converter and stops before any network request. */
async function responsesInput(context: Context): Promise<{ input: unknown[]; tools: unknown }> {
  let captured: { input: unknown[]; tools: unknown } | undefined;
  const events = responsesStream(responsesModel, normalizeContext(context), { apiKey: 'test-only', onPayload: payload => { captured = structuredClone(payload) as typeof captured; throw new Error('payload captured'); } });
  for await (const _event of events) { /* drain to the captured-payload error */ }
  assert.ok(captured, 'the converter produced a payload');
  return captured;
}
function reply(content: AssistantMessage['content'], reason: 'stop' | 'toolUse' = 'stop') {
  const message: AssistantMessage = { role: 'assistant', content, stopReason: reason, api: 'openai-completions', provider: providerId, model: modelId, timestamp: Date.now(), usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { ...zeroCost, total: 0 } } };
  const events = createAssistantMessageEventStream(); events.push({ type: 'start', partial: message }); events.push({ type: 'done', reason, message }); return events;
}
const calls = (...items: [string, Record<string, unknown>][]) => reply(items.map(([name, args]) => ({ type: 'toolCall' as const, id: id(), name, arguments: args })), 'toolUse');
const operation = (name: string, targetKind: 'Rhino' | 'Grasshopper', scope: 'RhinoDocument' | 'GhDocument', parameters: Record<string, unknown>, required: string[]): OperationCapability => ({ name, version: '1.0.0', source: 'host', targetKind, scope, parameterSchema: { type: 'object', properties: parameters, required, additionalProperties: false }, fileParameterPointers: [], description: name });
const runContext = (bundle: ReturnType<typeof loadBundle>) => ({ conversationId: id(), runId: id(), agentId: id(), skillBundleRef: bundleRef(bundle), authorizedArtifactRefs: [], frozenInput: { clientRequestId: id(), intent: 'Two targets', boardId: id(), expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] } });

/** Two documents of different kinds on one device, each addressed by its own server-issued targetRef. */
function fixture() {
  const deviceId = id();
  const gh: TargetAddress = { kind: 'host_selector', deviceId, hostInstanceId: id(), targetKind: 'Grasshopper', scope: 'GhDocument', documentId: id() };
  const rhino: TargetAddress = { kind: 'host_selector', deviceId, hostInstanceId: id(), targetKind: 'Rhino', scope: 'RhinoDocument', documentId: id() };
  const refs = { gh: 'ref-' + id(), rhino: 'ref-' + id() };
  const operations = [
    operation('gh_set_slider', 'Grasshopper', 'GhDocument', { Value: { type: 'number' } }, ['Value']),
    operation('gh_bake', 'Grasshopper', 'GhDocument', { Layer: { type: 'string' } }, ['Layer']),
    operation('wall', 'Rhino', 'RhinoDocument', { Length: { type: 'number' }, Mode: { type: 'string', enum: ['a', 'b'] } }, ['Length']),
    operation('window', 'Rhino', 'RhinoDocument', { Size: { type: 'number' } }, ['Size']),
  ];
  const discovery: DiscoveryResult = {
    targets: { deviceId, observedAt: now(), completeness: 'complete', targets: [gh, rhino].map(target => ({ target, availability: 'Ready' as const, displayName: 'Document', observation: { state: 'available' as const, observedAt: now() } })) },
    capabilities: { deviceId, observedAt: now(), completeness: 'complete', catalogHash: digest(operations.map(value => value.name)), routerStatus: 'Ready', hostStatus: 'Ready', operations, codeLanes: ['CSharpCode'], supportsHostContinuation: false },
  };
  let selected: keyof typeof refs | undefined;
  const surface = (): ExecutionToolSurface => selected ? { target: selected === 'gh' ? gh : rhino, targetRef: refs[selected], preference: 'auto', discovery } : { target: null, preference: 'auto' };
  const select = (reference?: string) => { if (reference) selected = reference === refs.gh ? 'gh' : 'rhino'; return { selectedTargetRef: reference ?? null, observations: [discovery] }; };
  return { refs, surface, select };
}

async function withSession(callbacks: (context: Context) => ReturnType<typeof reply>, extra: (targets: ReturnType<typeof fixture>) => Partial<PiCallbacks>, body: (targets: ReturnType<typeof fixture>, session: PiSession, bundle: ReturnType<typeof loadBundle>) => Promise<void>, prepare?: (transcriptPath: string, directory: string) => Promise<void>) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-execution-schema-'));
  let session: PiSession | undefined;
  try {
    const targets = fixture();
    const runtime = await ModelRuntime.create({ authPath: join(directory, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
    runtime.registerProvider(providerId, { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only', models: [{ id: modelId, name: 'Execution schema capture', reasoning: false, input: ['text'], cost: zeroCost, contextWindow: 131072, maxTokens: 1024 }], streamSimple: (_model, context) => callbacks(context) });
    await runtime.setRuntimeApiKey(providerId, 'test-only');
    const bundle = loadBundle();
    await prepare?.(join(directory, 'session.jsonl'), directory);
    session = await new EmbeddedPi({ provider: providerId, model: modelId, modelRuntime: runtime }).open({ transcriptPath: join(directory, 'session.jsonl'), workingDirectory: directory, bundle, callbacks: {
      toolSurface: async () => targets.surface(), discover: async reference => targets.select(reference),
      execute: async () => ({ checked: true }), requestInput: async () => [], createCode: async () => ({ artifactId: id(), version: 1 }), complete: async () => {}, delta() {}, syncHistory() {}, modelTurn() {},
      ...extra(targets),
    } });
    await body(targets, session, bundle);
  } finally { await session?.abort(); session?.dispose(); rmSync(directory, { recursive: true, force: true }); }
}

test('2.5 converter replay: discovery across targets, operation sets and target kinds leaves every sent input item byte-identical', { timeout: 30_000 }, async () => {
  const contexts: Context[] = []; let turn = 0; let failure: unknown; let executed = 0; let lookups = 0;
  let refs: { gh: string; rhino: string } | undefined;
  // Recall changes, repeats, fails and comes back empty between discoveries.
  const recall = async () => { const value = ['EXPERIENCE_ONE', 'EXPERIENCE_TWO', 'throw', undefined, 'EXPERIENCE_TWO', 'throw', 'EXPERIENCE_THREE', undefined][lookups++]; if (value === 'throw') throw new Error('memory peer unavailable'); return value; };
  await withSession(context => {
    contexts.push(JSON.parse(JSON.stringify(context)) as Context);
    try {
      const r = refs!;
      switch (++turn) {
        case 1: return calls(['aimo_discover', { targetRef: r.gh, operationNames: ['gh_set_slider'] }]);
        case 2: return calls(['aimo_execute', { targetRef: r.gh, operationOrCode: { kind: 'operation', name: 'gh_set_slider', version: '1.0.0', parameters: { Value: 2 } }, inputBindings: [] }]);
        case 3: return calls(['aimo_discover', { targetRef: r.rhino, operationNames: ['wall'] }]);
        case 4: return calls(['aimo_execute', { targetRef: r.rhino, operationOrCode: { kind: 'operation', name: 'wall', version: '1.0.0', parameters: { Length: 3 } }, inputBindings: [] }]);
        case 5: return calls(['aimo_discover', { targetRef: r.rhino, operationNames: ['wall', 'window'], codeLane: 'CSharpCode' }]);
        case 6: return calls(['aimo_discover', { targetRef: r.gh, operationNames: ['gh_bake', 'gh_set_slider'] }]);
        case 7: return calls(['aimo_execute', { targetRef: r.gh, operationOrCode: { kind: 'operation', name: 'gh_bake', version: '1.0.0', parameters: { Layer: 'out' } }, inputBindings: [] }]);
        case 8: return reply([{ type: 'text', text: 'Both documents updated.' }]);
        default: throw new Error('Unexpected turn');
      }
    } catch (error) { failure = error; return reply([{ type: 'text', text: 'Fixture stopped.' }]); }
  }, targets => { refs = targets.refs; return { execute: async () => { executed++; return { checked: true }; }, learningContext: recall, memoryResultAllowed: async () => true }; }, async (_targets, session, bundle) => {
    await session.prompt('Adjust the GH definition and the Rhino document.', runContext(bundle));
  });
  assert.ifError(failure); assert.equal(turn, 8); assert.equal(executed, 3); assert.equal(lookups, 8);
  const payloads = await assertStableReplay(contexts);
  const schemas = new Set<string>();
  for (const context of contexts) for (const message of context.messages) if (message.role === 'toolResult' && message.toolName === 'aimo_discover') {
    const schema = JSON.parse((message.content[0] as { text: string }).text).executionSchema; if (schema) schemas.add(JSON.stringify(schema));
  }
  assert.equal(schemas.size, 4, 'each discovery delivered its own exact schema as data');
  // A changed recall is appended; failed or empty lookups and repeats leave what was sent in place.
  const last = JSON.stringify(payloads.at(-1)!.input);
  assert.equal(last.split('EXPERIENCE_ONE').length - 1, 1); assert.equal(last.split('EXPERIENCE_TWO').length - 1, 1); assert.equal(last.split('EXPERIENCE_THREE').length - 1, 1);
  assert.ok(last.indexOf('EXPERIENCE_ONE') < last.indexOf('EXPERIENCE_TWO') && last.indexOf('EXPERIENCE_TWO') < last.indexOf('EXPERIENCE_THREE'));
});

/** Every request keeps every earlier-sent input item byte-identical, with identical tool definitions. */
async function assertStableReplay(contexts: Context[]) {
  const fingerprint = requestFingerprinter(); const payloads: { input: unknown[]; tools: unknown }[] = [];
  for (const context of contexts) {
    assert.ok(context.messages.every(message => message.role !== 'toolResult' || !message.addedToolNames?.length), 'no tool is introduced by a tool result');
    const payload = await responsesInput(context);
    assert.ok(payload.input.every(item => (item as { type?: string }).type !== 'additional_tools'));
    const observed = fingerprint(payload);
    assert.equal(observed.firstChangedIndex, undefined); assert.equal(observed.headerChanged, false);
    const previous = payloads.at(-1);
    if (previous) {
      assert.deepEqual(payload.tools, previous.tools, 'tool definitions are identical in every request');
      previous.input.forEach((item, index) => assert.equal(JSON.stringify(payload.input[index]), JSON.stringify(item), `input item ${index} was rewritten`));
    }
    payloads.push(payload);
  }
  return payloads;
}

test('2.5 converter replay: legacy result activation is ignored and re-registering tools changes the header', async () => {
  // What the old refreshSurface produced: aimo_execute activated by the aimo_discover result, then re-registered
  // with a new exact schema by a later discovery. Pi serializes the earlier item against the current registry.
  const schemaFor = (targetRef: string, name: string): Tool => ({ name: 'aimo_execute', description: 'Execute on the targetRef fixed by this schema.', parameters: { type: 'object', properties: { targetRef: { type: 'string', const: targetRef }, operationOrCode: { type: 'object', properties: { kind: { const: 'operation' }, name: { const: name } } }, inputBindings: { type: 'array' } }, required: ['targetRef', 'operationOrCode', 'inputBindings'], additionalProperties: false } as Tool['parameters'] });
  const discover: Tool = { name: 'aimo_discover', description: 'Discover.', parameters: { type: 'object', properties: { targetRef: { type: 'string' } }, additionalProperties: false } as Tool['parameters'] };
  const assistant = (call: ToolCall): AssistantMessage => ({ role: 'assistant', content: [call], stopReason: 'toolUse', api: 'openai-responses', provider: 'openai', model: 'responses-fixture', timestamp: 1, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { ...zeroCost, total: 0 } } });
  const result = (toolCallId: string, toolName: string, added?: string[]) => ({ role: 'toolResult' as const, toolCallId, toolName, content: [{ type: 'text' as const, text: '{}' }], isError: false, timestamp: 1, ...(added ? { addedToolNames: added } : {}) });
  const history: Context['messages'] = [
    { role: 'user', content: 'Two documents.', timestamp: 1 },
    assistant({ type: 'toolCall', id: 'call_1|fc_1', name: 'aimo_discover', arguments: { targetRef: 'gh' } }), result('call_1|fc_1', 'aimo_discover', ['aimo_execute']),
    assistant({ type: 'toolCall', id: 'call_2|fc_2', name: 'aimo_read_skill', arguments: {} }), result('call_2|fc_2', 'aimo_read_skill'),
  ];
  const first = await responsesInput({ systemPrompt: 'fixed', messages: history, tools: [discover, schemaFor('gh', 'gh_set_slider')] });
  const second = await responsesInput({ systemPrompt: 'fixed', messages: [...history, assistant({ type: 'toolCall', id: 'call_3|fc_3', name: 'aimo_discover', arguments: { targetRef: 'rhino' } }), result('call_3|fc_3', 'aimo_discover')], tools: [discover, schemaFor('rhino', 'wall')] });
  const fingerprint = requestFingerprinter(); fingerprint(first); const observed = fingerprint(second);
  const index = first.input.findIndex(item => (item as { type?: string }).type === 'additional_tools');
  assert.equal(index, -1, 'Pi 1.1.0 no longer activates declarations from legacy addedToolNames');
  assert.deepEqual(second.input.slice(0, first.input.length), first.input, 'earlier messages stay fixed');
  assert.equal(observed.headerChanged, true, 're-registering the schema still invalidates the provider header');
});

test('2.6 property: parameters violating the discovered exact schema are refused with zero host execution', { timeout: 30_000 }, async () => {
  let seed = 0x5eed_d6; const random = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
  const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)]!;
  const junk = () => pick<unknown>([{ nested: true }, [1, 2], 'not-a-number-' + Math.floor(random() * 1000), null]);
  type Args = Record<string, any>;
  let refs: { gh: string; rhino: string } | undefined;
  const valid = (): Args => ({ targetRef: refs!.rhino, operationOrCode: { kind: 'operation', name: 'wall', version: '1.0.0', parameters: { Length: 2, Mode: 'a' } }, inputBindings: [] });
  const mutations: ((args: Args) => void)[] = [
    args => { args.targetRef = pick([refs!.gh, 'ref-' + id(), 'unobserved']); },
    args => { delete args.targetRef; },
    args => { args.operationOrCode.name = pick(['window', 'gh_set_slider', 'missing_operation']); },
    args => { args.operationOrCode.version = pick(['2.0.0', '0.9.0', '1.0']); },
    args => { args.operationOrCode.parameters.Length = junk(); },
    args => { delete args.operationOrCode.parameters.Length; },
    args => { args.operationOrCode.parameters['Extra' + Math.floor(random() * 100)] = 1; },
    args => { args.operationOrCode.parameters.Mode = pick(['c', 'A', '', 'b ']); },
    args => { args.operationOrCode.kind = pick(['CodeCall', 'compose', 'unknown']); },
    args => { args.operationOrCode = { kind: 'code', lane: 'GhCode', codeArtifactRef: { artifactId: id(), version: 1 } }; },
    args => { args.operationOrCode.extra = 'undeclared'; },
    args => { args.operationOrCode = { kind: 'sequence', steps: [{ kind: 'operation', name: 'window', version: '1.0.0', parameters: { Size: 1 } }] }; },
    args => { args.inputBindings = pick([{}, 'none', [{ slot: 'bad' }]]); },
    args => { args.unexpected = true; },
  ];
  const variants: Args[] = [];
  const runCodeVariants: Args[] = [];
  let executed = 0; let ran = 0; let turn = 0; let failure: unknown; const contexts: Context[] = [];
  const metrics: RunMetrics = { modelTurns: 0, invalidToolCalls: 0 };
  await withSession(context => {
    contexts.push(JSON.parse(JSON.stringify(context)) as Context);
    try {
      // Before any discovery the call has no exact schema to satisfy.
      if (++turn === 1) return calls(['aimo_execute', valid()]);
      if (turn === 2) {
        const early = JSON.parse((context.messages.filter(message => message.role === 'toolResult').at(-1) as { content: { text: string }[] }).content[0]!.text);
        assert.equal(early.error.code, 'target_reference_conflict'); assert.match(early.error.message, /aimo_discover/);
        return calls(['aimo_discover', { targetRef: refs!.rhino, operationNames: ['wall'], codeLane: 'CSharpCode' }]);
      }
      if (turn === 3) {
        for (let i = 0; i < 64; i++) {
          const args = valid(); const applied = new Set<number>();
          for (let count = 1 + Math.floor(random() * 3); applied.size < count;) applied.add(Math.floor(random() * mutations.length));
          for (const index of [...applied].sort((a, b) => a - b)) mutations[index]!(args); // whole-call replacements come after field edits
          variants.push(args);
        }
        for (const change of [(a: Args) => { a.lane = 'GhCode'; }, (a: Args) => { a.targetRef = refs!.gh; }, (a: Args) => { delete a.targetRef; }, (a: Args) => { a.lane = 'Python'; }]) {
          const args: Args = { lane: 'CSharpCode', name: 'probe.cs', content: 'return 1;', inputBindings: [], targetRef: refs!.rhino }; change(args); runCodeVariants.push(args);
        }
        return calls(...variants.map(args => ['aimo_execute', args] as [string, Args]), ...runCodeVariants.map(args => ['aimo_run_code', args] as [string, Args]));
      }
      if (turn === 4) return calls(['aimo_execute', valid()]);
      return reply([{ type: 'text', text: 'Done.' }]);
    } catch (error) { failure = error; return reply([{ type: 'text', text: 'Fixture stopped.' }]); }
  }, targets => { refs = targets.refs; return { execute: async () => { executed++; return { checked: true }; }, runCode: async () => { ran++; return { checked: true }; }, diagnostic: event => recordDiagnostic(metrics, event) }; }, async (_targets, session, bundle) => {
    await session.prompt('Probe invalid calls.', runContext(bundle));
  });
  assert.ifError(failure); assert.equal(turn, 5);
  const refused = contexts[3]!.messages.filter(message => message.role === 'toolResult' && ['aimo_execute', 'aimo_run_code'].includes(message.toolName));
  assert.equal(refused.length, variants.length + runCodeVariants.length + 1);
  assert.ok(refused.every(message => message.role === 'toolResult' && message.isError), 'every violating variant is refused');
  const codes = new Set(refused.map(message => { try { return JSON.parse((message.content[0] as { text: string }).text).error.code as string; } catch { return 'sdk_validation'; } }));
  assert.ok([...codes].every(code => ['execution_schema_mismatch', 'target_reference_conflict', 'code_lane_unavailable', 'sdk_validation'].includes(code)), [...codes].join());
  assert.ok(codes.has('execution_schema_mismatch'));
  assert.equal(ran, 0, 'no refused code run reached its callback');
  assert.equal(executed, 1, 'only the final valid call reached the host');
  // 2.7 compares invalidToolCalls with its baseline, so refusals inside the callback must count like SDK rejections did.
  assert.equal(metrics.invalidToolCalls, refused.length);
  assert.equal(metrics.tools!.aimo_execute!.errors + metrics.tools!.aimo_run_code!.errors, refused.length);
  assert.equal(requestCoverage(metrics).prefixStability, 'unknown', 'the scripted transport reports no payloads');
});

test('concurrent discoveries of different targets each return their own target schema', { timeout: 30_000 }, async () => {
  let turn = 0; let failure: unknown; const executed: string[] = [];
  let refs: { gh: string; rhino: string } | undefined;
  const names = (schema: any) => {
    const resolve = (node: any): any => node.$ref ? resolve(schema.aimo_execute.$defs[node.$ref.split('/').at(-1)]) : node;
    return resolve(schema.aimo_execute.properties.operationOrCode).oneOf.map((choice: any) => resolve(choice).properties.name?.const).filter(Boolean).sort();
  };
  await withSession(context => {
    try {
      const r = refs!;
      switch (++turn) {
        // One assistant message, two discoveries: Pi runs them concurrently and the GH lookup is the slower one.
        case 1: return reply([{ type: 'toolCall', id: 'discover-gh', name: 'aimo_discover', arguments: { targetRef: r.gh, operationNames: ['gh_set_slider'] } }, { type: 'toolCall', id: 'discover-rhino', name: 'aimo_discover', arguments: { targetRef: r.rhino, operationNames: ['wall'] } }], 'toolUse');
        case 2: {
          const results = new Map(context.messages.filter(message => message.role === 'toolResult').map(message => [message.role === 'toolResult' ? message.toolCallId : '', JSON.parse(((message as { content: { text: string }[] }).content[0]!).text)]));
          const gh = results.get('discover-gh'), rhino = results.get('discover-rhino');
          assert.equal(gh.executionSchema.targetRef, r.gh); assert.deepEqual(names(gh.executionSchema), ['gh_set_slider']);
          assert.deepEqual(gh.executionSelection.operations.map((operation: { name: string }) => operation.name), ['gh_set_slider']);
          assert.equal(rhino.executionSchema.targetRef, r.rhino); assert.deepEqual(names(rhino.executionSchema), ['wall']);
          return calls(['aimo_execute', { targetRef: r.rhino, operationOrCode: { kind: 'operation', name: 'wall', version: '1.0.0', parameters: { Length: 1 } }, inputBindings: [] }]);
        }
        case 3: return reply([{ type: 'text', text: 'Done.' }]);
        default: throw new Error('Unexpected turn');
      }
    } catch (error) { failure = error; return reply([{ type: 'text', text: 'Fixture stopped.' }]); }
  }, targets => {
    refs = targets.refs;
    return {
      discover: async reference => { if (reference === targets.refs.gh) await new Promise(resolve => setTimeout(resolve, 40)); return targets.select(reference); },
      execute: async (_callId, _call, _bindings, _signal, targetRef) => { executed.push(targetRef!); return { checked: true }; },
    };
  }, async (_targets, session, bundle) => { await session.prompt('Discover both documents.', runContext(bundle)); });
  assert.ifError(failure); assert.equal(turn, 3); assert.deepEqual(executed, [refs!.rhino], 'the last discovery holds the focus');
});

test('revoked recall is removed only at one recorded reset boundary', { timeout: 30_000 }, async () => {
  const contexts: Context[] = []; let turn = 0; let failure: unknown; let permitted = true; let transcriptPath = ''; let transcript = '';
  let refs: { gh: string; rhino: string } | undefined;
  await withSession(context => {
    contexts.push(JSON.parse(JSON.stringify(context)) as Context);
    try {
      const r = refs!;
      switch (++turn) {
        case 1: return calls(['aimo_discover', { targetRef: r.gh, operationNames: ['gh_set_slider'] }]);
        case 2: permitted = false; return calls(['aimo_discover', { targetRef: r.rhino, operationNames: ['wall'] }]);
        case 3: return calls(['aimo_discover', { targetRef: r.rhino, operationNames: ['window'] }]);
        case 4: return reply([{ type: 'text', text: 'Done.' }]);
        default: throw new Error('Unexpected turn');
      }
    } catch (error) { failure = error; return reply([{ type: 'text', text: 'Fixture stopped.' }]); }
  }, targets => { refs = targets.refs; return { learningContext: async () => permitted ? 'REVOCABLE_EXPERIENCE' : null }; }, async (_targets, session, bundle) => {
    await session.prompt('Use experience while permitted.', runContext(bundle));
    transcript = readFileSync(transcriptPath, 'utf8');
  }, async path => { transcriptPath = path; });
  assert.ifError(failure); assert.equal(turn, 4);
  const [first, second, third, fourth] = contexts.map(context => JSON.stringify(context.messages));
  assert.match(first!, /REVOCABLE_EXPERIENCE/); assert.match(second!, /REVOCABLE_EXPERIENCE/);
  assert.doesNotMatch(third!, /REVOCABLE_EXPERIENCE/); assert.doesNotMatch(fourth!, /REVOCABLE_EXPERIENCE/);
  const fingerprint = requestFingerprinter(); const observed = [];
  for (const context of contexts) observed.push(fingerprint(await responsesInput(context)));
  assert.deepEqual(observed.map(value => value.firstChangedIndex !== undefined), [false, false, true, false], 'exactly one prefix change, at the revocation');
  assert.equal(transcript.match(/"customType":"aimo.context_reset"/g)?.length, 1, 'the boundary is recorded once');
  assert.match(transcript, /"reason":"experience_revoked"/); assert.doesNotMatch(transcript, /REVOCABLE_EXPERIENCE/, 'recalled content is never persisted');
});

test('a resumed session whose history holds the former additional_tools activation is never rewritten again', { timeout: 30_000 }, async () => {
  const contexts: Context[] = []; let turn = 0; let failure: unknown; let executed = 0; let transcriptPath = '';
  let refs: { gh: string; rhino: string } | undefined;
  await withSession(context => {
    contexts.push(JSON.parse(JSON.stringify(context)) as Context);
    try {
      const r = refs!;
      switch (++turn) {
        case 1: return calls(['aimo_discover', { targetRef: r.gh, operationNames: ['gh_set_slider'] }]);
        case 2: return calls(['aimo_execute', { targetRef: r.gh, operationOrCode: { kind: 'operation', name: 'gh_set_slider', version: '1.0.0', parameters: { Value: 1 } }, inputBindings: [] }]);
        case 3: return calls(['aimo_discover', { targetRef: r.rhino, operationNames: ['wall'] }]);
        case 4: return calls(['aimo_execute', { targetRef: r.rhino, operationOrCode: { kind: 'operation', name: 'wall', version: '1.0.0', parameters: { Length: 1 } }, inputBindings: [] }]);
        case 5: return reply([{ type: 'text', text: 'Done.' }]);
        default: throw new Error('Unexpected turn');
      }
    } catch (error) { failure = error; return reply([{ type: 'text', text: 'Fixture stopped.' }]); }
  }, targets => { refs = targets.refs; return { execute: async () => { executed++; return { checked: true }; } }; }, async (_targets, session, bundle) => {
    await session.prompt('Continue on both documents.', runContext(bundle));
    assert.match(readFileSync(transcriptPath, 'utf8'), /"addedToolNames":\["aimo_execute"\]/, 'the persisted history itself is not edited');
  }, async (path, directory) => {
    // History written by the former strategy: the discover result activated aimo_execute, which was never called.
    transcriptPath = path;
    const { SessionManager } = await import('@earendil-works/pi-coding-agent');
    writeFileSync(path, '');
    const manager = SessionManager.open(path, directory, directory);
    const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { ...zeroCost, total: 0 } };
    manager.appendMessage({ role: 'user', content: [{ type: 'text', text: 'Earlier task.' }], timestamp: 1 });
    manager.appendMessage({ role: 'assistant', content: [{ type: 'toolCall', id: 'call_old|fc_old', name: 'aimo_discover', arguments: { operationNames: ['wall'] } }], api: 'openai-responses', provider: 'openai', model: 'earlier', usage, stopReason: 'toolUse', timestamp: 2 });
    manager.appendMessage({ role: 'toolResult', toolCallId: 'call_old|fc_old', toolName: 'aimo_discover', content: [{ type: 'text', text: '{"discovery":{}}' }], isError: false, timestamp: 3, addedToolNames: ['aimo_execute'] } as never);
    manager.appendMessage({ role: 'assistant', content: [{ type: 'text', text: 'Earlier task stopped before execution.' }], api: 'openai-responses', provider: 'openai', model: 'earlier', usage, stopReason: 'stop', timestamp: 4 });
  });
  assert.ifError(failure); assert.equal(turn, 5); assert.equal(executed, 2);
  // The first converted request is the resume boundary; from then on, including the first aimo_execute use, nothing moves.
  await assertStableReplay(contexts);
  assert.ok(contexts[0]!.messages.some(message => message.role === 'toolResult' && message.toolName === 'aimo_discover' && message.toolCallId === 'call_old|fc_old'), 'the historical activation is part of the replayed history');
});


test('4.5 real SDK attaches an exact example after eight rejected calls, once per context', async () => {
  let turn = 0, failure: unknown; let refs: { gh: string; rhino: string };
  await withSession(context => {
    try {
      turn++;
      if (turn === 1) return calls(['aimo_discover', { targetRef: refs.gh, operationNames: ['gh_set_slider'] }]);
      if (turn <= 9) return calls(['aimo_execute', { targetRef: refs.gh, operationOrCode: { kind: 'operation', name: 'gh_set_slider', version: '1.0.0', parameters: { Value: 'invalid' } }, inputBindings: [] }]);
      if (turn === 10 || turn === 11) {
        if (turn === 11) {
          const result = context.messages.filter(message => message.role === 'toolResult').at(-1)! as any;
          const value = JSON.parse(result.content[0].text);
          assert.equal(value.example.arguments.targetRef, refs.gh);
          assert.equal(value.example.arguments.operationOrCode.name, 'gh_set_slider');
          assert.ok(Buffer.byteLength(JSON.stringify(value.example)) <= 1024);
        }
        return calls(['aimo_discover', { targetRef: refs.gh, operationNames: ['gh_set_slider'] }]);
      }
      const result = context.messages.filter(message => message.role === 'toolResult').at(-1)! as any;
      assert.equal(JSON.parse(result.content[0].text).example, undefined);
      return reply([{ type: 'text', text: 'Done.' }]);
    } catch (error) { failure = error; return reply([{ type: 'text', text: 'Stopped.' }]); }
  }, targets => { refs = targets.refs; return {}; }, async (_targets, session, bundle) => { await session.prompt('Test rejection feedback.', runContext(bundle)); });
  assert.ifError(failure); assert.equal(turn, 12);
});
