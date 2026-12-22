// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { join, resolve } from 'node:path';
import { CloudSubagents } from '../apps/cloud/src/subagents/bridge.js';
import { AiMoSessionService } from '../apps/cloud/src/sessions.js';
import type { RunRecord } from '../apps/cloud/src/records.js';
import { loadLocalPiRuntime } from '../apps/cloud/src/pi-config.js';
import { credentialHash } from '../apps/cloud/src/auth.js';
import { bytesHash, id } from '../apps/cloud/src/store.js';
import { SseJsonResponseModelObserver } from '@aimo/agent-orchestrator/pi';
import type { Artifact, ArtifactRef, WorkerRunConfig } from '@aimo/contracts';

const configDirectory = resolve(process.argv[2] ?? '/var/lib/aimo-model');
const output = resolve(process.argv[3] ?? '.aimo-build/orchestration-product-samples-' + Date.now());
const imageRoot = resolve(process.argv[4] ?? '.aimo-build/orchestration-host-20260910');
const initialImage = join(imageRoot, 'initial.png'); const finalImage = join(imageRoot, 'final-before-cleanup.png');
const python = resolve('.aimo-build/knowledge-venv/bin/python'); const knowledgeScript = resolve('services/knowledge/worker.py'); const modelCache = resolve('.aimo-build/knowledge-models');
for (const path of [initialImage, finalImage, python, knowledgeScript, resolve('.aimo-build/skills/manifest.json')]) readFileSync(path);
mkdirSync(output, { recursive: true, mode: 0o700 });

const sol = { provider: 'openai-codex', id: 'gpt-5.6-sol' };
const gemini = { provider: 'antigravity', id: 'gemini-3.8-flash' };
const observer = new SseJsonResponseModelObserver([{ provider: sol.provider }]);
const originalAttach = CloudSubagents.prototype.attach;
CloudSubagents.prototype.attach = function (runtime) {
  originalAttach.call(this, runtime);
  const runner = (this as unknown as { runner?: { options?: { responseModelObserver?: unknown } } }).runner;
  if (runner?.options) runner.options.responseModelObserver = observer;
};

const sourceText = `---
title: AiMo facade evaluation notes
jurisdiction: sample-only
version: 2026-09-10
normative: false
---
# Facade evaluation notes

## Independent module guidance
A reusable rectangular facade panel module uses a preferred module width of 1200 mm. Panels wider than 1500 mm require a documented engineering review. Validate positive dimensions and return deterministic row, column and rectangle coordinates.

## Dependent rule
For the evaluation bay calculator, the maximum permitted bay width is 1350 mm. Compute the bay count with ceiling(totalWidth / 1350), then distribute equal actual widths so no bay exceeds 1350 mm. This is sample project guidance, not a regulatory claim.
`;

type Scenario = { id: 'independent' | 'dependent' | 'visual'; title: string; inputImages?: true; baseline: string; delegated: string };
const scenarios: Scenario[] = [
  { id: 'independent', title: 'Independent implementation plus retrieval',
    baseline: 'Complete both independent outputs yourself without delegation: (1) search project knowledge for facade module width guidance and cite the retrieved numeric limits and sample-only status in the final summary; (2) create a complete standalone C# file named independent-grid.cs defining reusable panel rectangles with positive-input validation and a short usage example. Do not use host tools. Deliver the code artifact and finish with a concise evidence summary.',
    delegated: 'Complete two independent outputs using the available fast workers where useful: project-knowledge retrieval of facade module numeric limits and sample-only status, plus a complete standalone C# independent-grid.cs implementation with positive-input validation and a usage example. Ready independent work should be dispatched together; code work uses the Sol medium preset and routine retrieval may use Gemini. Review the returned work, avoid reimplementing an accepted candidate, deliver the code artifact, and finish with a concise sourced summary. Do not use host tools.' },
  { id: 'dependent', title: 'Retrieval before dependent implementation',
    baseline: 'First search project knowledge for the exact maximum bay rule. Only after reading the result, implement it yourself in a complete standalone C# file named rule-driven-grid.cs. The code must derive bay count and equal actual width from the retrieved limit, validate positive total width, and include a usage example. State the source sample status. Do not delegate or use host tools; deliver the code artifact.',
    delegated: 'First have a fast worker search project knowledge for the exact maximum bay rule and sample status. Do not assume the number. After consuming that result, delegate a new dependent code task to Sol medium whose instruction includes the retrieved numeric rule; it should save complete rule-driven-grid.cs with validation and an example. Review both results, avoid duplicating the child implementation, and deliver the accepted code artifact. Do not use host tools.' },
  { id: 'visual', title: 'Localized visual repair from real before/after images', inputImages: true,
    baseline: 'The two authorized PNG inputs are real internal captures from before and after a localized pavilion repair. Read both images yourself. Identify concrete visible changes and create localized-visual-repair.cs containing a small pure C# repair-parameter record and deterministic adjustment method for canopy width, entrance clearance and column spacing. Include before/after rationale in comments. This is offline evidence analysis: do not claim this run executed or saved Rhino. Deliver the code and summarize the visual comparison.',
    delegated: 'The two authorized PNG inputs are real internal captures from before and after a localized pavilion repair. Delegate a bounded visual/code review to the vision-capable Sol medium worker with both image refs. Ask it to identify concrete visible changes and save localized-visual-repair.cs containing a small pure C# repair-parameter record and deterministic adjustment method for canopy width, entrance clearance and column spacing, with before/after rationale in comments. The parent must also read both images for final review, accept or reject the candidate explicitly, avoid reimplementing accepted code, and deliver it. This is offline evidence analysis: do not claim this run executed or saved Rhino.' },
];

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function upload(service: AiMoSessionService, actor: ReturnType<AiMoSessionService['auth']['authenticate']>, projectId: string, name: string, mediaType: string, kind: 'file' | 'image', bytes: Buffer): Promise<ArtifactRef> {
  const ticket = service.artifacts.create(actor, projectId, { name, mediaType, size: bytes.length, purpose: 'reference', kind, parentRefs: [] });
  await service.artifacts.receive(ticket.uploadId, ticket.uploadToken, Readable.from([bytes]) as never);
  return service.artifacts.complete(actor, ticket.uploadId, { size: bytes.length, contentHash: bytesHash(bytes) }).artifactRef;
}

function transcriptUsage(service: AiMoSessionService, conversationId: string, runId: string) {
  const path = service.store.require<{ transcriptPath: string }>('conversation', conversationId).transcriptPath;
  const entries = readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
  const assistant = entries.filter(entry => entry.type === 'message' && entry.message?.role === 'assistant' && entry.message.provider && entry.message.model);
  const usage = assistant.reduce((sum, entry) => {
    const row = entry.message.usage ?? {}; sum.input += row.input ?? 0; sum.output += row.output ?? 0; sum.cacheRead += row.cacheRead ?? 0; sum.cacheWrite += row.cacheWrite ?? 0; sum.cost += row.cost?.total ?? 0; return sum;
  }, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 });
  const messages = service.conversation({ kind: 'user', principalId: 'sample-owner', sessionId: '', csrfToken: '' }, conversationId).messages.filter(message => message.runId === runId);
  return { usage, firstAssistantAt: messages.filter(message => message.role === 'assistant').map(message => Date.parse(message.createdAt)).filter(Number.isFinite).sort((a, b) => a - b)[0], entries };
}

const toolCalls = (entries: any[]) => entries.filter(entry => entry.type === 'message' && entry.message?.role === 'assistant')
  .flatMap(entry => entry.message.content ?? []).filter(part => part.type === 'toolCall').map(part => part.name as string);

const contains = (text: string, pattern: RegExp) => pattern.test(text);
function rubric(scenario: Scenario['id'], outcome: string | null, codeText: string, finalText: string, usedKnowledge: boolean) {
  const checks = scenario === 'independent' ? [
    ['completed', outcome === 'succeeded'], ['knowledge limits', usedKnowledge && contains(finalText, /1200/) && contains(finalText, /1500/)],
    ['sample status', contains(finalText, /sample|样例|示例/i)], ['validation', contains(codeText, /throw|Argument|positive|大于零/i)], ['example and coordinates', contains(codeText, /example|示例/i) && contains(codeText, /row|column|rectangle|矩形/i)],
  ] : scenario === 'dependent' ? [
    ['completed', outcome === 'succeeded'], ['knowledge used', usedKnowledge && contains(finalText + codeText, /1350/)], ['ceiling rule', contains(codeText, /Ceiling/) && contains(codeText, /1350/)],
    ['validation', contains(codeText, /throw|Argument|positive|大于零/i)], ['example', contains(codeText, /example|示例/i)],
  ] : [
    ['completed', outcome === 'succeeded'], ['three localized parameters', contains(codeText, /canopy/i) && contains(codeText, /entrance/i) && contains(codeText, /column/i)],
    ['before after rationale', contains(codeText + finalText, /before|after|之前|之后|前后/i)], ['visual specifics', contains(finalText, /canopy|entrance|column|雨棚|入口|柱/i)],
    ['no host claim', !contains(finalText, /executed in rhino|saved (?:the )?rhino|已在rhino执行|已保存rhino/i)],
  ];
  return { score: checks.filter(([, pass]) => pass).length, maximum: checks.length, checks: checks.map(([criterion, pass]) => ({ criterion, pass })) };
}

async function runMode(mode: 'baseline' | 'delegated') {
  const root = join(output, mode); mkdirSync(root, { recursive: true, mode: 0o700 });
  const configured = await loadLocalPiRuntime(configDirectory, join(root, 'model-cache'), false, mode === 'delegated' ? ['antigravity'] : []);
  const service = new AiMoSessionService({ dataDirectory: join(root, 'data'), initialize: true, publicUrl: 'http://127.0.0.1:1', taskProgress: false,
    skillManifest: resolve('.aimo-build/skills/manifest.json'), accounts: [{ principalId: 'sample-owner', accountName: 'sample-owner', displayName: 'Sample owner', credentialHash: credentialHash('sample-only') }],
    pi: { provider: configured.provider, model: configured.model, thinkingLevel: configured.thinkingLevel, modelRuntime: configured.runtime },
    ...(mode === 'delegated' ? { workers: { policy: { allowed: [sol, gemini], serviceFastModel: gemini, revision: 'product-samples-20260910', thinkingByModel: { [sol.provider + '/' + sol.id]: 'medium', [gemini.provider + '/' + gemini.id]: 'off' }, presets: { code: { model: sol, thinkingLevel: 'medium' }, routine: { model: gemini, thinkingLevel: 'off' } } }, limits: { taskTimeoutMs: 300_000, runTokens: 196_000, reservationTokens: 12000 } } } : {}),
    knowledge: { python, script: knowledgeScript, database: join(root, 'knowledge.db'), model: 'BAAI/bge-small-zh-v1.5', revision: '7999e1d3359715c523056ef9478215996d62a620', dimension: 512, cache: modelCache, timeoutMs: 120_000, agentIngestProjects: [] },
  });
  try {
    const login = service.auth.login('sample-owner', 'sample-only'); const actor = service.auth.authenticate('aimo_session=' + login.sessionId, undefined);
    const project = service.createProject(actor, 'Orchestration product samples ' + mode);
    const source = await upload(service, actor, project.projectId, 'facade-evaluation-notes.md', 'text/markdown', 'file', Buffer.from(sourceText));
    const knowledgeJob = service.knowledge!.enqueue(actor, project.projectId, source, id());
    while (['queued', 'running'].includes(service.knowledge!.job(actor, knowledgeJob.jobId).state)) await delay(100);
    if (service.knowledge!.job(actor, knowledgeJob.jobId).state !== 'indexed') throw new Error('knowledge_index_failed_' + mode);
    const initial = await upload(service, actor, project.projectId, 'internal-initial.png', 'image/png', 'image', readFileSync(initialImage));
    const final = await upload(service, actor, project.projectId, 'internal-final.png', 'image/png', 'image', readFileSync(finalImage));
    const rows = [];
    for (const scenario of scenarios) {
      const conversation = service.createConversation(actor, project.projectId, { title: mode + ' · ' + scenario.title });
      const board = service.board(actor, project.defaultBoardId); const acceptedAt = Date.now();
      const config: WorkerRunConfig | undefined = mode === 'delegated' ? { allowedModels: [sol, gemini] } : undefined;
      const receipt = service.submit(actor, conversation.conversationId, { clientRequestId: randomUUID(), intent: scenario[mode], boardId: board.boardId, expectedBoardRevision: board.revision,
        inputArtifactRefs: scenario.inputImages ? [initial, final] : [], selectionRefs: [], annotations: [], ...(config ? { workerConfig: config } : {}) });
      const deadline = Date.now() + 480_000;
      while (service.getRun(actor, receipt.runId).run.phase !== 'terminal' && Date.now() < deadline) await delay(250);
      if (service.getRun(actor, receipt.runId).run.phase !== 'terminal') service.cancel(actor, receipt.runId, id());
      const record = service.store.require<RunRecord>('run', receipt.runId); const run = record.run; const terminalAt = Date.now();
      const artifacts = service.artifacts.list(project.projectId).filter(artifact => artifact.sourceRunId === run.runId);
      const codeArtifacts = artifacts.filter(artifact => artifact.kind === 'code');
      const codeText = codeArtifacts.map(artifact => readFileSync(service.artifacts.path({ artifactId: artifact.artifactId, version: artifact.version }), 'utf8')).join('\n');
      const finalText = service.conversation(actor, conversation.conversationId).messages.filter(message => message.runId === run.runId && message.role === 'assistant').map(message => message.text).join('\n');
      const parent = transcriptUsage(service, conversation.conversationId, run.runId);
      const tasks = service.workers?.manager.list({ principalId: record.principalId, projectId: record.projectId, conversationId: run.conversationId, runId: run.runId }) ?? [];
      const childUsage = tasks.reduce((sum, task) => { sum.input += task.usage.input; sum.output += task.usage.output; sum.cacheRead += task.usage.cacheRead; sum.cacheWrite += task.usage.cacheWrite; sum.cost = sum.cost === null || task.usage.cost === null ? null : sum.cost + task.usage.cost; return sum; }, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 as number | null });
      const overlapPairs = tasks.flatMap((left, index) => tasks.slice(index + 1).map(right => [left, right] as const)).filter(([left, right]) => left.modelRequestStartedAt !== undefined && left.finishedAt !== undefined && right.modelRequestStartedAt !== undefined && right.finishedAt !== undefined && Math.max(left.modelRequestStartedAt, right.modelRequestStartedAt) < Math.min(left.finishedAt, right.finishedAt));
      const candidateRefs = new Set(tasks.flatMap(task => service.store.get<ArtifactRef[]>('worker_candidates', task.id) ?? []).map(ref => ref.artifactId + ':' + ref.version));
      const parentImplementationArtifacts = codeArtifacts.filter(artifact => !candidateRefs.has(artifact.artifactId + ':' + artifact.version));
      const parentToolCalls = toolCalls(parent.entries); const workerToolCalls = tasks.flatMap(task => {
        const path = join(root, 'data', 'transcripts', 'workers', task.id + '.jsonl');
        return toolCalls(readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)));
      });
      const usedKnowledge = parentToolCalls.includes('aimo_knowledge') || workerToolCalls.includes('aimo_knowledge');
      const parentVisualReads = service.store.all<{ runId: string }>('visual_read').filter(receipt => receipt.runId === run.runId).length;
      const workerImageReads = service.store.all<{ taskId: string }>('worker_image_read').filter(receipt => tasks.some(task => task.id === receipt.taskId)).length;
      const row = { mode, scenario: scenario.id, title: scenario.title, runId: run.runId, outcome: run.outcome, errorCode: run.error?.code, totalMs: terminalAt - acceptedAt,
        firstAssistantVisibleMs: parent.firstAssistantAt ? parent.firstAssistantAt - Date.parse(run.acceptedAt) : null, parentTurns: record.metrics.modelTurns, parentUsage: parent.usage, childUsage,
        tasks: tasks.map(task => ({ taskId: task.id, batchId: task.batchId, purpose: task.input.purpose, state: task.state, requestedModel: task.requestedModel, resolvedModel: task.resolvedModel, observedModel: task.observedModel, modelVerification: task.modelVerification, startedAt: task.modelRequestStartedAt, finishedAt: task.finishedAt, usage: task.usage, acceptance: task.acceptance })),
        overlapPairs: overlapPairs.map(pair => pair.map(task => task.id)), deliverables: run.deliverableRefs ?? [], codeArtifacts: codeArtifacts.map(artifact => ({ artifactId: artifact.artifactId, name: artifact.name, contentHash: artifact.contentHash, fromWorkerCandidate: candidateRefs.has(artifact.artifactId + ':' + artifact.version) })),
        parentImplementationArtifacts: parentImplementationArtifacts.map(artifact => artifact.name), parentRepeatedDelegatedImplementation: mode === 'delegated' && candidateRefs.size > 0 && parentImplementationArtifacts.length > 0,
        parentToolCalls, workerToolCalls, parentRepeatedDelegatedRetrieval: mode === 'delegated' && parentToolCalls.includes('aimo_knowledge') && workerToolCalls.includes('aimo_knowledge'), parentVisualReads, workerImageReads,
        knowledgeUsed: usedKnowledge, rubric: rubric(scenario.id, run.outcome, codeText, finalText, usedKnowledge), finalTextHash: 'sha256:' + createHash('sha256').update(finalText).digest('hex'), finalText,
        visualInputs: scenario.inputImages ? [{ name: 'initial', sha256: bytesHash(readFileSync(initialImage)) }, { name: 'final', sha256: bytesHash(readFileSync(finalImage)) }] : [], hostExecutionCount: service.store.all('execution').filter((entry: any) => entry.submit?.runId === run.runId).length };
      rows.push(row); writeFileSync(join(root, scenario.id + '.json'), JSON.stringify(row, null, 2) + '\n'); console.log(JSON.stringify({ mode, scenario: scenario.id, outcome: run.outcome, totalMs: row.totalMs, rubric: row.rubric.score, tasks: row.tasks.length }));
    }
    return rows;
  } finally { await service.close(); }
}

try {
  const baseline = await runMode('baseline'); const delegated = await runMode('delegated');
  const comparisons = scenarios.map(scenario => {
    const pure = baseline.find(row => row.scenario === scenario.id)!; const worker = delegated.find(row => row.scenario === scenario.id)!;
    return { scenario: scenario.id, baselineMs: pure.totalMs, delegatedMs: worker.totalMs, deltaMs: worker.totalMs - pure.totalMs, baselineFirstVisibleMs: pure.firstAssistantVisibleMs, delegatedFirstVisibleMs: worker.firstAssistantVisibleMs,
      baselineQuality: pure.rubric.score + '/' + pure.rubric.maximum, delegatedQuality: worker.rubric.score + '/' + worker.rubric.maximum, delegatedTasks: worker.tasks.length, overlapPairs: worker.overlapPairs,
      parentRepeatedDelegatedImplementation: worker.parentRepeatedDelegatedImplementation, parentRepeatedDelegatedRetrieval: worker.parentRepeatedDelegatedRetrieval };
  });
  const result = { schemaVersion: 'aimo/orchestration-product-samples/v1', generatedAt: new Date().toISOString(), source: { parent: 'configured gpt-6-astra', workers: [sol, gemini], solObserver: 'per-request SSE model field', geminiObserver: 'unavailable; remains unverified', knowledge: 'real local BGE + Milvus Lite', visual: [initialImage, finalImage], hostExecutedByThisScript: false }, baseline, delegated, comparisons };
  writeFileSync(join(output, 'RESULTS.json'), JSON.stringify(result, null, 2) + '\n');
  if ([...baseline, ...delegated].some(row => row.outcome !== 'succeeded' || row.rubric.score < 4 || row.hostExecutionCount !== 0) || delegated.some(row => row.tasks.length === 0 || row.parentRepeatedDelegatedImplementation)) process.exitCode = 1;
} finally { CloudSubagents.prototype.attach = originalAttach; }
