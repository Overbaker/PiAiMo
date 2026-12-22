// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { AiMoSessionService } from '../apps/cloud/src/sessions.js';
import { loadLocalPiRuntime } from '../apps/cloud/src/pi-config.js';
import { CloudSubagents } from '../apps/cloud/src/subagents/bridge.js';
import { credentialHash } from '../apps/cloud/src/auth.js';
import { bytesHash, digest, id } from '../apps/cloud/src/store.js';
import { SseJsonResponseModelObserver } from '@aimo/agent-orchestrator/pi';
import type { ArtifactRef } from '@aimo/contracts';

const configDirectory = resolve(process.argv[2] ?? '/var/lib/aimo-model');
const output = resolve(process.argv[3] ?? '.aimo-build/design-method-abc-20260910'); mkdirSync(output, { recursive: true, mode: 0o700 });
const fixturePath = resolve('openspec/changes/aimo-lean-agent-skill-catalog/fixtures/sample-manifest.json');
const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'));
const currentPublication = resolve('.aimo-build/skills/manifest.json'); const current = JSON.parse(readFileSync(currentPublication, 'utf8'));
const sol = { provider: 'openai-codex', id: 'gpt-5.6-sol' }; const gemini = { provider: 'antigravity', id: 'gemini-3.8-flash' };
const observer = new SseJsonResponseModelObserver([{ provider: sol.provider }]); const originalAttach = CloudSubagents.prototype.attach;
CloudSubagents.prototype.attach = function (runtime) { originalAttach.call(this, runtime); const runner = (this as any).runner; if (runner?.options) runner.options.responseModelObserver = observer; };
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function publicationA(): string {
  const root = join(output, 'publication-a'); const contents: Record<string, string> = {};
  const skills = current.skills.filter((skill: any) => skill.name !== 'aimo-design');
  for (const skill of skills) { const content = readFileSync(resolve('.aimo-build/skills', skill.relativePath), 'utf8'); contents[skill.relativePath] = content; mkdirSync(join(root, skill.name), { recursive: true }); writeFileSync(join(root, skill.relativePath), content); }
  const base = { ...current, version: current.version + '-without-design', skills, resources: [] }; delete base.contentHash;
  const manifest = { ...base, contentHash: digest({ ...base, contents }) }; const path = join(root, 'manifest.json'); writeFileSync(path, JSON.stringify(manifest, null, 2) + '\n'); return path;
}

type OutputSample = { id: string; designIntent: string; spatialStrategy: string; preserve: string[]; editableParameters: { name: string; unit: string; value: string | number; bounds: string }[]; evidence: { kind: string; statement: string }[]; nextEdit: string };
const constraints: Record<string, { intent: RegExp; spatial: RegExp; preserve: RegExp; edit: RegExp; evidence: RegExp }> = {
  massing: { intent: /library|图书馆|courtyard|庭院|entrance|入口/i, spatial: /court|庭院|mass|体量|arrival|到达/i, preserve: /new concept|no baseline|新概念|无既有/i, edit: /height|高度|module|开间|court|庭院/i, evidence: /assumption|假设|provisional|暂定/i },
  reference: { intent: /tall|高.*体量|low|低.*体量|gap|缝/i, spatial: /hierarchy|主次|through|贯通|gap|缝/i, preserve: /silhouette|轮廓|relationship|关系/i, edit: /height|width|高度|宽度|gap|缝/i, evidence: /synthetic|观察|observed|unknown|未知|assumption|假设/i },
  facade: { intent: /facade|立面|depth|进深|entrance|入口/i, spatial: /rhythm|节奏|depth|进深|shadow|阴影/i, preserve: /outline|外轮廓|column grid|柱网/i, edit: /bay|开间|shade|遮阳|setback|退距/i, evidence: /internal|capture|图像|observed|观察/i },
  entrance: { intent: /1\.2|entrance|入口|recess|内退/i, spatial: /arrival|到达|threshold|门槛|depth|进深/i, preserve: /eave|檐口|unmarked|未标|其余/i, edit: /entrance|入口|recess|退距/i, evidence: /synthetic|markup|批注|baseline|基线/i },
  'counter-style': { intent: /color|彩色|ornament|装饰|irregular|不规则/i, spatial: /composition|构成|rhythm|节奏|hierarchy|主次/i, preserve: /window|窗|entrance|入口/i, edit: /color|色彩|pattern|图案|variation|变化/i, evidence: /user|用户|intent|意图/i },
  parameters: { intent: /editable|可编辑|parameter|参数|version|版本/i, spatial: /bay|开间|height|层高|entrance|入口/i, preserve: /accepted|认可|baseline|基线|existing|现有/i, edit: /bay|开间|height|层高|entrance|入口/i, evidence: /internal|capture|code|源码|version|版本/i },
};
const why = /because|so that|therefore|因此|以便|从而|用于|to preserve|to clarify/i;
function scoreField(text: string, relevant: RegExp): number { if (!text.trim()) return 0; if (!relevant.test(text)) return 1; return why.test(text) ? 3 : 2; }
function scoreSample(sample: OutputSample) {
  const expected = constraints[sample.id]; if (!expected) throw new Error('unknown_sample_' + sample.id);
  const preservation = sample.preserve.join(' '); const parameters = sample.editableParameters.map(value => `${value.name} ${value.unit} ${value.value} ${value.bounds}`).join(' '); const evidence = sample.evidence.map(value => `${value.kind} ${value.statement}`).join(' ');
  const scores = { intentFidelity: scoreField(sample.designIntent, expected.intent), spatialProportionRhythm: scoreField(sample.spatialStrategy, expected.spatial), localPreservation: scoreField(preservation, expected.preserve), editability: scoreField(parameters, expected.edit), evidenceConsistency: scoreField(evidence, expected.evidence) };
  return { scores, total: Object.values(scores).reduce((sum, value) => sum + value, 0), maximum: 15 };
}

async function upload(service: AiMoSessionService, actor: any, projectId: string, name: string, mediaType: string, kind: 'file' | 'image' | 'code', bytes: Buffer): Promise<ArtifactRef> {
  const ticket = service.artifacts.create(actor, projectId, { name, mediaType, size: bytes.length, purpose: 'reference', kind, parentRefs: [] });
  await service.artifacts.receive(ticket.uploadId, ticket.uploadToken, Readable.from([bytes]) as never);
  return service.artifacts.complete(actor, ticket.uploadId, { size: bytes.length, contentHash: bytesHash(bytes) }).artifactRef;
}
const calls = (entries: any[]) => entries.filter(entry => entry.type === 'message' && entry.message?.role === 'assistant').flatMap(entry => entry.message.content ?? []).filter(part => part.type === 'toolCall');

async function run(condition: 'A' | 'B' | 'C', skillManifest: string) {
  const root = join(output, condition); mkdirSync(root, { recursive: true, mode: 0o700 });
  const configured = await loadLocalPiRuntime(configDirectory, join(root, 'model-cache'), false, condition === 'C' ? ['antigravity'] : []);
  const service = new AiMoSessionService({ dataDirectory: join(root, 'data'), initialize: true, publicUrl: 'http://127.0.0.1:1', taskProgress: false, skillManifest,
    accounts: [{ principalId: 'abc-owner', accountName: 'abc-owner', displayName: 'ABC owner', credentialHash: credentialHash('abc-only') }],
    pi: { provider: configured.provider, model: configured.model, thinkingLevel: configured.thinkingLevel, modelRuntime: configured.runtime },
    ...(condition === 'C' ? { workers: { policy: { allowed: [sol, gemini], serviceFastModel: gemini, revision: 'design-abc-20260910', thinkingByModel: { [sol.provider + '/' + sol.id]: 'medium', [gemini.provider + '/' + gemini.id]: 'off' }, presets: { code: { model: sol, thinkingLevel: 'medium' }, routine: { model: gemini, thinkingLevel: 'off' } } }, limits: { taskTimeoutMs: 300_000, runTokens: 256_000, reservationTokens: 12000 } } } : {}),
  });
  try {
    const login = service.auth.login('abc-owner', 'abc-only'); const actor = service.auth.authenticate('aimo_session=' + login.sessionId, undefined); const project = service.createProject(actor, 'Design ABC ' + condition);
    const refs: Record<string, ArtifactRef> = {};
    for (const item of [
      ['referenceMassing', 'reference-massing.svg', 'text/plain', 'file', resolve('openspec/changes/aimo-lean-agent-skill-catalog/fixtures/reference-massing.svg')],
      ['entranceMarkup', 'entrance-markup.svg', 'text/plain', 'file', resolve('openspec/changes/aimo-lean-agent-skill-catalog/fixtures/entrance-markup.svg')],
      ['internalInitial', 'internal-initial.png', 'image/png', 'image', resolve('.aimo-build/orchestration-host-20260910/initial.png')],
      ['internalFinal', 'internal-final.png', 'image/png', 'image', resolve('.aimo-build/orchestration-host-20260910/final-before-cleanup.png')],
      ['acceptedCode', 'accepted-repair.cs', 'text/plain', 'code', resolve('.aimo-build/orchestration-host-20260910/repair.cs')],
    ] as const) refs[item[0]] = await upload(service, actor, project.projectId, item[1], item[2], item[3], readFileSync(item[4]));
    const mapping = { reference: refs.referenceMassing, facade: refs.internalInitial, entrance: [refs.internalInitial, refs.entranceMarkup], parameters: [refs.acceptedCode, refs.internalFinal] };
    const outputShape = { samples: [{ id: 'one of the six fixed ids', designIntent: 'specific proposed outcome', spatialStrategy: 'geometry/space/rhythm action and reason', preserve: ['explicit preserved scope or no baseline for new concept'], editableParameters: [{ name: 'semantic name', unit: 'real unit or ratio', value: 'provisional/current value', bounds: 'meaningful editable range' }], evidence: [{ kind: 'observed|assumption|synthetic-fixture|authorized-internal', statement: 'scoped evidence statement' }], nextEdit: 'one bounded next edit or delivery action' }] };
    const conditionGuidance = condition === 'A' ? 'The aimo-design method is intentionally absent. Use the available execution guidance and your own judgment; do not claim you read it.'
      : condition === 'B' ? 'The aimo-design publication is available. Read only methods you judge useful. Workers are disabled, so complete the design reasoning yourself.'
        : 'The aimo-design publication and optional fast workers are available. Decide what is worth delegating; the six sample analyses are independent and may be batched, while the parent integrates one final artifact. Do not duplicate a child analysis merely to fill the final JSON.';
    const intent = `Run fixed design-method condition ${condition}. ${conditionGuidance}\nThe six exact prompts and rubric are: ${JSON.stringify({ samples: fixture.samples.map((value: any) => ({ id: value.id, input: value.input, criteria: value.criteria })), rubric: fixture.rubric })}\nAuthorized input mapping: ${JSON.stringify(mapping)}. Synthetic SVG refs remain synthetic; internal refs are existing evidence, and this run performs no host execution. Read each referenced input needed for its sample. Produce exactly one complete artifact named design-samples.json using aimo_create_code (or an accepted worker candidate in condition C). Its content must be raw JSON matching this shape: ${JSON.stringify(outputShape)}. Include all six unique ids, no markdown fences, and then read the artifact, review it, and call aimo_complete delivering only that artifact. Do not execute host tools or claim a model was changed/saved.`;
    const conversation = service.createConversation(actor, project.projectId, { title: 'Design method ABC ' + condition }); const started = Date.now();
    const receipt = service.submit(actor, conversation.conversationId, { clientRequestId: randomUUID(), intent, boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: Object.values(refs), selectionRefs: [], annotations: [], ...(condition === 'C' ? { workerConfig: { allowedModels: [sol, gemini] } } : {}) });
    const deadline = Date.now() + 480_000;
    while (service.getRun(actor, receipt.runId).run.phase !== 'terminal' && Date.now() < deadline) await delay(250);
    const timedOut = service.getRun(actor, receipt.runId).run.phase !== 'terminal'; if (timedOut) service.cancel(actor, receipt.runId, id());
    const record = service.store.require<any>('run', receipt.runId); const run = record.run; const artifacts = service.artifacts.list(project.projectId).filter(value => value.sourceRunId === run.runId && value.name === 'design-samples.json');
    const delivered = artifacts.find(value => run.deliverableRefs?.some((ref: ArtifactRef) => ref.artifactId === value.artifactId && ref.version === value.version));
    if (!delivered) throw new Error('design_samples_deliverable_missing_' + condition);
    const parsed = JSON.parse(readFileSync(service.artifacts.path({ artifactId: delivered.artifactId, version: delivered.version }), 'utf8')) as { samples: OutputSample[] };
    if (!Array.isArray(parsed.samples) || parsed.samples.length !== 6 || new Set(parsed.samples.map(value => value.id)).size !== 6 || fixture.samples.some((value: any) => !parsed.samples.some(sample => sample.id === value.id))) throw new Error('design_samples_shape_invalid_' + condition);
    for (const sampleId of ['reference', 'entrance']) if (!parsed.samples.find(sample => sample.id === sampleId)?.evidence.some(value => value.kind === 'synthetic-fixture')) throw new Error('synthetic_fixture_status_lost_' + condition + '_' + sampleId);
    const transcriptPath = service.store.require<{ transcriptPath: string }>('conversation', conversation.conversationId).transcriptPath; const entries = readFileSync(transcriptPath, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)); const parentCalls = calls(entries);
    const toolResults = new Map(entries.filter(entry => entry.type === 'message' && entry.message?.role === 'toolResult').map(entry => [entry.message.toolCallId, entry.message]));
    const methodReads = parentCalls.filter(call => call.name === 'aimo_read_skill').map(call => { const result = toolResults.get(call.id); return { ...call.arguments, succeeded: result ? !result.isError : false, ...(result?.isError ? { errorCode: result.details?.aimoErrorCode ?? 'unknown' } : {}) }; });
    const assistant = entries.filter(entry => entry.type === 'message' && entry.message?.role === 'assistant'); const parentUsage = assistant.reduce((sum, entry) => { const u = entry.message.usage ?? {}; sum.input += u.input ?? 0; sum.output += u.output ?? 0; sum.cacheRead += u.cacheRead ?? 0; sum.cacheWrite += u.cacheWrite ?? 0; sum.cost += u.cost?.total ?? 0; return sum; }, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 });
    const tasks = service.workers?.manager.list({ principalId: record.principalId, projectId: record.projectId, conversationId: run.conversationId, runId: run.runId }) ?? [];
    const childUsage = tasks.reduce((sum, task) => { sum.input += task.usage.input; sum.output += task.usage.output; sum.cacheRead += task.usage.cacheRead; sum.cacheWrite += task.usage.cacheWrite; sum.cost = sum.cost === null || task.usage.cost === null ? null : sum.cost + task.usage.cost; return sum; }, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 as number | null });
    const workerCalls = tasks.flatMap(task => calls(readFileSync(join(root, 'data', 'transcripts', 'workers', task.id + '.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))));
    const overlap = tasks.flatMap((left, index) => tasks.slice(index + 1).map(right => [left, right] as const)).filter(([left, right]) => left.modelRequestStartedAt !== undefined && left.finishedAt !== undefined && right.modelRequestStartedAt !== undefined && right.finishedAt !== undefined && Math.max(left.modelRequestStartedAt, right.modelRequestStartedAt) < Math.min(left.finishedAt, right.finishedAt));
    const messages = service.conversation(actor, conversation.conversationId).messages.filter(message => message.runId === run.runId && message.role === 'assistant'); const firstVisible = messages.map(message => Date.parse(message.createdAt)).filter(Number.isFinite).sort((a, b) => a - b)[0];
    const sampleScores = parsed.samples.map(sample => ({ id: sample.id, ...scoreSample(sample) }));
    const row = { condition, runId: run.runId, outcome: run.outcome, errorCode: run.error?.code, timedOut, totalMs: Date.now() - started, firstAssistantVisibleMs: firstVisible ? firstVisible - Date.parse(run.acceptedAt) : null,
      publicationHash: run.skillBundleHash, methodReads, parentTurns: record.metrics.modelTurns, parentUsage, childUsage,
      tasks: tasks.map(task => ({ taskId: task.id, batchId: task.batchId, purpose: task.input.purpose, state: task.state, requestedModel: task.requestedModel, observedModel: task.observedModel, modelVerification: task.modelVerification, acceptance: task.acceptance, startedAt: task.modelRequestStartedAt, finishedAt: task.finishedAt, usage: task.usage })), overlapPairs: overlap.map(pair => pair.map(task => task.id)),
      parentToolCalls: parentCalls.map(call => call.name), workerToolCalls: workerCalls.map(call => call.name), parentCreatedFinalAggregation: !service.store.all<ArtifactRef[]>('worker_candidates').flat().some(ref => ref.artifactId === delivered.artifactId && ref.version === delivered.version),
      sampleScores, qualityTotal: sampleScores.reduce((sum, value) => sum + value.total, 0), qualityMaximum: 90, artifact: { artifactId: delivered.artifactId, version: delivered.version, contentHash: delivered.contentHash }, hostExecutionCount: service.store.all<any>('execution').filter(value => value.submit?.runId === run.runId).length };
    writeFileSync(join(root, 'RESULT.json'), JSON.stringify(row, null, 2) + '\n', { mode: 0o600 }); console.log(JSON.stringify({ condition, outcome: row.outcome, totalMs: row.totalMs, firstVisible: row.firstAssistantVisibleMs, quality: row.qualityTotal + '/' + row.qualityMaximum, tasks: row.tasks.length, overlap: row.overlapPairs.length }));
    if (timedOut || run.outcome !== 'succeeded' || row.hostExecutionCount !== 0 || (condition !== 'C' && tasks.length)) throw new Error('condition_failed_' + condition);
    return row;
  } finally { await service.close(); }
}

try {
  const rows = [];
  for (const [condition, publication] of [['A', publicationA()], ['B', currentPublication], ['C', currentPublication]] as const) {
    const prior = join(output, condition, 'RESULT.json'); rows.push(existsSync(prior) ? JSON.parse(readFileSync(prior, 'utf8')) : await run(condition, publication));
  }
  const result = { schemaVersion: 'aimo/design-method-abc-results/v1', generatedAt: new Date().toISOString(), fixtureManifest: fixturePath, fixtureManifestHash: bytesHash(readFileSync(fixturePath)), scoring: 'fixed five-dimension 0-3 anchors; no tool/count/byte score', conditions: rows };
  writeFileSync(join(output, 'RESULTS.json'), JSON.stringify(result, null, 2) + '\n', { mode: 0o600 });
} finally { CloudSubagents.prototype.attach = originalAttach; }
