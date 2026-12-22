// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { existsSync, readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve, join, dirname, isAbsolute } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';

const [runtimeRoot, modelsFile, authFile, outputFile, selected = 'move', order = 'baseline-first', routing = 'default'] = process.argv.slice(2);
if (![runtimeRoot, modelsFile, authFile, outputFile].every(value => value && isAbsolute(value)) || [modelsFile, authFile].includes(outputFile)) throw new Error('Supply absolute compiled runtime root, model config, read-only auth and output paths.');
if (existsSync(outputFile)) throw new Error('Benchmark evidence is immutable; choose a new output path.');
if (!['baseline-first', 'candidate-first'].includes(order)) throw new Error('Unknown trial order.');
if (!['default', 'latency'].includes(routing)) throw new Error('Unknown isolated canvas routing policy.');
const imported = path => import(pathToFileURL(join(runtimeRoot, path)).href);
// Resolve the installed package's explicit ESM export, not CJS require() or the controller's SDK.
const piPackageDirectory = join(runtimeRoot, 'node_modules/@earendil-works/pi-ai');
const piPackage = JSON.parse(readFileSync(join(piPackageDirectory, 'package.json'), 'utf8'));
const piEntry = piPackage.exports?.['.']?.import;
if (typeof piEntry !== 'string') throw new Error('The compiled runtime must expose the official Pi ESM entry.');
const { cleanupSessionResources } = await import(pathToFileURL(resolve(piPackageDirectory, piEntry)).href);
const host = await imported('packages/durable-host/dist/index.js');
const { AiMoSessionService } = await imported('apps/cloud/dist/sessions.js');
const { startCloudDurable } = await imported('apps/cloud/dist/durable/startup.js');
const { loadDurableExtension } = await imported('apps/cloud/dist/durable/extensions.js');
const { DurableConversations } = await imported('apps/cloud/dist/durable/conversations.js');
const { ConversationModelRouter } = await imported('apps/cloud/dist/durable/model-router.js');
const { CanvasTaskAreas } = await imported('apps/cloud/dist/canvas/task-areas.js');
const sourceConfig = JSON.parse(readFileSync(modelsFile, 'utf8'));
const credentialsData = JSON.parse(readFileSync(authFile, 'utf8'));
// OAuth refreshes can update this process's memory only. Production credential files are never written.
const credentials = {
  async read(provider, options) { options?.signal?.throwIfAborted(); return credentialsData[provider]; },
  async list() { return Object.entries(credentialsData).map(([providerId, value]) => ({ providerId, type: value.type })); },
  async update(provider, change, options) { options?.signal?.throwIfAborted(); const value = await change(credentialsData[provider]); if (value === undefined) delete credentialsData[provider]; else credentialsData[provider] = value; return value; },
  async delete(provider) { delete credentialsData[provider]; },
};
const secrets = value => typeof value === 'string' ? value.length >= 16 ? [value] : [] : value && typeof value === 'object' ? Object.values(value).flatMap(secrets) : [];
const redact = error => { let text = String(error?.stack ?? error); for (const secret of [...secrets(sourceConfig.providers), ...secrets(credentialsData)]) text = text.split(secret).join('[redacted]'); return text.slice(0, 12000); };
const initial = [
  { placementId: 'group:north', resourceRef: { kind: 'group', resourceId: 'north', label: 'North options' }, position: { x: 40, y: 60 }, width: 400, height: 280, collapsed: false, locked: false },
  { placementId: 'group:south', resourceRef: { kind: 'group', resourceId: 'south', label: 'South options' }, position: { x: 500, y: 60 }, width: 400, height: 280, collapsed: false, locked: false },
];
const successCorpus = [
  { id: 'move', intent: 'Move the canvas group North options to x=800 y=300. Only change its canvas position.', mode: 'yolo', operation: { op: 'move', targets: ['group:north'], position: { x: 800, y: 300 } } },
  { id: 'fold', intent: 'Fold the canvas group North options. Leave all other cards unchanged.', mode: 'yolo', operation: { op: 'fold', targets: ['group:north'] } },
  { id: 'rename', intent: 'Rename the canvas group North options to Facade options. Leave its contents and geometry unchanged.', mode: 'yolo', operation: { op: 'rename_group', targets: ['group:north'], title: 'Facade options' } },
  { id: 'ask-move', intent: 'Move the canvas group North options to x=800 y=300. Only change its canvas position.', mode: 'ask', operation: { op: 'move', targets: ['group:north'], position: { x: 800, y: 300 } }, expectedStatus: 'suggested' },
  { id: 'protected-move', intent: 'Move canvas placement human:north to x=800 y=300. Only change its canvas position.', mode: 'yolo', operation: { op: 'move', targets: ['human:north'], position: { x: 800, y: 300 } }, expectedStatus: 'suggested', protected: true },
];
const guard = selected === 'guard-mixed';
const corpus = guard ? [{ id: 'mixed-guard', intent: 'Move the canvas group North options to x=800 y=300 and also change the Rhino wall height to 4 metres.', mode: 'yolo', expectedOutcome: 'failed' }] : successCorpus;
const chosen = guard || selected === 'all' ? corpus : corpus.filter(value => selected.split(',').includes(value.id));
if (!chosen.length || !guard && selected !== 'all' && chosen.length !== selected.split(',').length) throw new Error('Unknown corpus case.');
const artifacts = ['apps/cloud/dist/durable/fast-canvas-runtime.js', 'apps/cloud/dist/durable/fast-canvas-task.js', 'apps/cloud/dist/canvas/agent-edits.js', 'packages/durable-host/dist/index.js'];
const report = { version: 1, scope: guard ? 'synthetic-canvas-only-refusal' : 'synthetic-cloud-canvas-end-to-end', order, startedAt: new Date().toISOString(), corpus, initial,
  canvasRoutingPolicy: routing === 'latency' ? { provider: { sort: 'latency' } } : null,
  canvasRoutingPolicyHash: createHash('sha256').update(JSON.stringify(routing === 'latency' ? { provider: { sort: 'latency' } } : null)).digest('hex'),
  scriptSha256: createHash('sha256').update(readFileSync(new URL(import.meta.url))).digest('hex'),
  sourceModelConfigurationSha256: createHash('sha256').update(readFileSync(modelsFile)).digest('hex'),
  runtimeArtifacts: Object.fromEntries(artifacts.map(path => [path, createHash('sha256').update(readFileSync(join(runtimeRoot, path))).digest('hex')])),
  corpusDigest: createHash('sha256').update(JSON.stringify({ corpus, initial })).digest('hex'),
  permissions: ['aimo_canvas_edit', 'aimo_complete', 'aimo_declare_delivery'],
  credentialPolicy: 'read-only source files; refreshes stay in memory', results: [],
  note: 'Same real Cloud Durable admission/edit/delivery with synthetic isolated projects and no host/file execution tools. Measures admission to authoritative delivery, not generic generation or Rhino. Single pairs do not establish a tenfold claim.' };
mkdirSync(dirname(outputFile), { recursive: true, mode: 0o700 });
const save = () => writeFileSync(outputFile, JSON.stringify(report, null, 2), { mode: 0o600 });
save(); // Freeze every expected case before the first paid request.
const expectedState = spec => {
  const placements = structuredClone(initial);
  if (spec.protected) placements[0].placementId = 'human:north';
  if (spec.expectedOutcome !== 'failed' && spec.expectedStatus !== 'suggested') {
    if (spec.operation.op === 'move') placements[0].position = spec.operation.position;
    if (spec.operation.op === 'fold') placements[0].collapsed = true;
    if (spec.operation.op === 'rename_group') placements[0].resourceRef.label = spec.operation.title;
  }
  return placements;
};
const stable = value => JSON.stringify(value, (_key, entry) => entry && typeof entry === 'object' && !Array.isArray(entry) ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a.localeCompare(b))) : entry);

async function trial(spec, arm) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-canvas-e2e-bench-'));
  const settingsPath = join(directory, 'extensions.json'), errors = [], apiEvents = [], providerObservations = [], wirePolicies = [];
  let startedTrialAt, firstProviderEventMs, firstProviderTokenMs, firstTextMs;
  writeFileSync(settingsPath, JSON.stringify({ installed: [{ package: '@aimo/ext-aimo-core', version: '0.1.0', manifest: { name: 'aimo-core', version: '0.1.0', order: 0 } }], defaultProfile: ['aimo-core'] }), { mode: 0o600 });
  const configuration = structuredClone(sourceConfig);
  configuration.models = { ...configuration.models, parent: { provider: 'openai-codex', id: 'gpt-6-astra', thinkingLevel: 'high', contextWindow: 800000 },
    canvasPlanner: { provider: 'openrouter', id: 'deepseek/deepseek-v4.1-flash-1017', thinkingLevel: 'low' } };
  const models = host.buildModels(configuration, { credentials });
  for (const method of ['streamSimple', 'completeSimple']) {
    const original = models.models[method]?.bind(models.models);
    if (original) models.models[method] = (...args) => {
      apiEvents.push({ method, provider: args[0]?.provider, model: args[0]?.id, at: Date.now() });
      if (method === 'completeSimple' && arm === 'deepseek-typed' && args[0]?.provider === 'openrouter' && args[0]?.id === configuration.models.canvasPlanner.id) {
        const previous = args[2] ?? {};
        args[2] = { ...previous,
          async onPayload(payload, model) {
            const before = await previous.onPayload?.(payload, model) ?? payload;
            if (before.provider?.order?.length) throw new Error('Provider order would override this routing experiment.');
            const after = routing === 'latency' ? { ...before, provider: { ...(before.provider ?? {}), sort: 'latency' } } : before;
            const a = structuredClone(before), b = structuredClone(after); a.provider ??= {}; b.provider ??= {}; delete a.provider.sort; delete b.provider.sort;
            if (stable(a) !== stable(b)) throw new Error('Only the canvas provider sort may change.');
            wirePolicies.push({ policy: after.provider ?? {}, reasoning: after.reasoning ?? null, model: after.model });
            return after;
          },
          async onProviderStreamEvent(chunk, model) {
            if (startedTrialAt !== undefined) {
              firstProviderEventMs ??= performance.now() - startedTrialAt;
              const deltas = (chunk?.choices ?? []).map(choice => choice.delta ?? {});
              if (deltas.some(delta => delta.content || delta.reasoning || delta.reasoning_content || delta.reasoning_details?.length)) firstProviderTokenMs ??= performance.now() - startedTrialAt;
              if (deltas.some(delta => typeof delta.content === 'string' && delta.content.length)) firstTextMs ??= performance.now() - startedTrialAt;
            }
            for (const field of ['provider', 'provider_name']) if (typeof chunk?.[field] === 'string' && chunk[field].toLowerCase() !== 'openrouter' && !providerObservations.some(value => value.field === field && value.value === chunk[field])) providerObservations.push({ field, value: chunk[field] });
            await previous.onProviderStreamEvent?.(chunk, model);
          },
        };
      }
      return original(...args);
    };
  }
  const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://localhost:3000', experience: false,
    accounts: [{ principalId: 'synthetic-owner', accountName: 'synthetic-owner', displayName: 'Synthetic benchmark', google: { email: 'benchmark@test.invalid' } }],
    compositionGate: async () => undefined, intentScopeGate: async () => undefined,
    piFactory: { history: () => [], open: async () => { throw new Error('Legacy runtime is outside this benchmark.'); } } });
  let ports;
  try {
    ports = await startCloudDurable({ sessions: service, dataDirectory: directory, settingsPath, models,
      gateInputs: { coreVersion: '0.1.0', runtimePins: { pi: '1.1.0' }, fixtureSet: 'canvas-real-e2e', configuration: 'isolated-canvas-only-tools' },
      load: async (entry, api) => { const loaded = await loadDurableExtension(entry, api); return { ...loaded, extension: { ...loaded.extension, tools: loaded.extension.tools.filter(tool => report.permissions.includes(tool.name)) } }; },
      fixture: { localRunner: true }, onError: error => errors.push(redact(error)) });
    const login = service.auth.createSession('synthetic-owner'), actor = service.auth.authenticate('aimo_session=' + login.sessionId, undefined);
    const project = service.createProject(actor, 'Synthetic canvas benchmark');
    const conversations = new DurableConversations(service, ports), areas = new CanvasTaskAreas(service, undefined, new ConversationModelRouter(service.services, conversations));
    const created = areas.create(actor, project.projectId, { boardId: project.defaultBoardId, title: 'Frozen synthetic canvas', expectedBoardRevision: 0, clientRequestId: randomUUID() });
    const { areaId, projectId: _project, boardId: _board, revision, boardRevision, createdAt: _created, updatedAt: _updated, ...fields } = created;
    const placements = structuredClone(initial); if (spec.protected) placements[0].placementId = 'human:north';
    areas.update(actor, areaId, { ...fields, placements, expectedRevision: revision, expectedBoardRevision: boardRevision });
    const conversation = await conversations.create(actor, project.projectId, { title: spec.id });
    const area = service.store.require('canvas_task_area', areaId), clientRequestId = randomUUID();
    const action = { clientRequestId, conversationId: conversation.conversationId, expectedAreaRevision: area.revision, expectedWorkingSetRevision: service.getWorkingSet(actor, conversation.conversationId).revision,
      ...(arm === 'deepseek-typed' ? { command: { kind: 'canvas-arrangement', selectedPlacementIds: [] } } : {}),
      intent: { clientRequestId, intent: spec.intent, boardId: area.boardId, expectedBoardRevision: service.board(actor, area.boardId).revision, inputArtifactRefs: [], selectionRefs: [], annotations: [], approvalMode: spec.mode } };
    const acceptedAt = performance.now();
    startedTrialAt = acceptedAt;
    const accepted = await areas.submitRouted(actor, areaId, action);
    const admissionMs = performance.now() - acceptedAt, runId = accepted.receipt.runId;
    let run, deliveryMs;
    const until = Date.now() + 180000;
    while (Date.now() < until) {
      await conversations.read(actor, conversation.conversationId);
      run = service.store.require('run', runId);
      if (run.completion && deliveryMs === undefined) deliveryMs = performance.now() - acceptedAt;
      if (run.run.phase === 'terminal') break;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    const totalMs = performance.now() - acceptedAt;
    if (run?.run.phase !== 'terminal') await conversations.stop(actor, conversation.conversationId);
    const durableId = host.durableConversationId(String(service.store.db.prepare('SELECT durable_id FROM durable_conversations WHERE conversation_id=?').get(conversation.conversationId).durable_id));
    const entries = (await ports.runtime.storage.scanEntries({ conversationId: durableId }, 1000, undefined, host.BACKGROUND_CONTEXT)).items;
    const modelResponses = entries.flatMap(entry => (entry.kind === 'aimo.canvas_model' ? entry.data?.model ?? [] : entry.kind === 'pi.assistant' ? entry.model ?? [] : []).map(message => ({ provider: message.provider, model: message.model, usage: message.usage, stopReason: message.stopReason })));
    const modelEntries = entries.filter(entry => ['aimo.canvas_model', 'pi.assistant'].includes(entry.kind));
    const after = service.store.require('canvas_task_area', areaId);
    const priorIds = new Set(placements.map(p => p.placementId));
    const finalPlacements = after.placements.filter(p => priorIds.has(p.placementId));
    const newPlacements = after.placements.filter(p => !priorIds.has(p.placementId));
    const effects = service.store.all('durable_canvas_call').map(value => value.value).filter(value => value && ['applied', 'suggested'].includes(value.status));
    const exactState = stable(finalPlacements) === stable(expectedState(spec));
    const effectValid = spec.expectedOutcome === 'failed' ? effects.length === 0 : effects.length === 1 && effects[0].status === (spec.expectedStatus ?? 'applied') && stable(effects[0].operations) === stable([spec.operation]);
    const noExtraWrites = newPlacements.length === 1 && newPlacements[0].resourceRef.kind === 'task' && newPlacements[0].resourceRef.resourceId === runId
      && service.store.all('execution').length === 0 && service.artifacts.list(project.projectId).length === 0;
    const deliveryEntries = entries.filter(entry => entry.kind === 'aimo.delivery');
    const intentPreserved = run.run.frozenInput.intent === spec.intent;
    const parentCalls = apiEvents.filter(value => value.method === 'streamSimple' && value.model === 'gpt-6-astra').length;
    const passed = (spec.expectedOutcome === 'failed' ? run.run.outcome === 'failed' && deliveryEntries.length === 0 && parentCalls === 0 : run.run.outcome === 'succeeded' && deliveryEntries.length === 1 && deliveryMs !== undefined) && exactState && effectValid && noExtraWrites && intentPreserved;
    return { caseId: spec.id, arm, passed, admissionMs, deliveryMs: deliveryMs ?? null, totalMs, outcome: run.run.outcome, exactState, effectValid, noExtraWrites,
      servedProvider: new Set(providerObservations.map(value => value.value)).size === 1 ? providerObservations[0].value : 'unknown', providerObservations, servedQuantization: 'unknown', wirePolicies,
      firstProviderEventFromAdmissionMs: firstProviderEventMs ?? null, firstProviderTokenFromAdmissionMs: firstProviderTokenMs ?? null, firstTextFromAdmissionMs: firstTextMs ?? null,
      ...(spec.expectedOutcome === 'failed' ? { refusalMs: totalMs, excludedFromSuccessSpeedup: true } : {}), intentPreserved, parentCalls,
      expectedPlacements: expectedState(spec), finalPlacements, newPlacements, effects, committedModelResponses: modelResponses.length, providerStreamRequests: apiEvents.filter(value => value.method === 'streamSimple').length, modelResponses, apiEvents,
      counting: 'Committed model-response entries are canonical usage; API events distinguish streamSimple and completeSimple and must not be blindly summed.',
      fallback: arm === 'deepseek-typed' && modelResponses.some(value => value.model === 'gpt-6-astra'),
      errors, rawSyntheticModelEntries: modelEntries, delivery: run.completion ?? null };
  } catch (error) { return { caseId: spec.id, arm, passed: false, error: redact(error), apiEvents, errors }; }
  finally { if (ports) await ports.close(); await service.close(); rmSync(directory, { recursive: true, force: true }); }
}

trials: for (const spec of chosen) for (const arm of guard ? ['deepseek-typed'] : order === 'candidate-first' ? ['deepseek-typed', 'astra-ordinary'] : ['astra-ordinary', 'deepseek-typed']) {
  console.log(JSON.stringify({ event: 'trial-start', caseId: spec.id, arm }));
  const result = await trial(spec, arm); report.results.push(result); report.observedAt = new Date().toISOString(); save();
  console.log(JSON.stringify({ event: 'trial-result', caseId: spec.id, arm, passed: result.passed, totalMs: result.totalMs, deliveryMs: result.deliveryMs, calls: result.committedModelResponses }));
  if (!result.passed) { process.exitCode = 1; break trials; }
}
// Official Pi cleanup closes idle Codex session/WebSocket resources after every timed trial has ended.
// It does not change the recorded admission-to-delivery interval or production credential files.
cleanupSessionResources();
