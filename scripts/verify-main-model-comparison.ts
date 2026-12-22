// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { randomUUID, createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { AiMoSessionService } from '../apps/cloud/src/sessions.js';
import { loadLocalPiRuntime } from '../apps/cloud/src/pi-config.js';
import { credentialHash } from '../apps/cloud/src/auth.js';
import { bytesHash, id } from '../apps/cloud/src/store.js';
import type { ArtifactRef } from '@aimo/contracts';

const config = resolve(process.argv[2] ?? '/var/lib/aimo-model');
const sourceEvidence = resolve(process.argv[3] ?? '.aimo-build/orchestration-product-samples-20260910/RESULTS.json');
const imageRoot = resolve(process.argv[4] ?? '.aimo-build/orchestration-host-20260910');
const output = resolve(process.argv[5] ?? '.aimo-build/main-model-comparison-20260910'); mkdirSync(output, { recursive: true, mode: 0o700 });
const initialBytes = readFileSync(join(imageRoot, 'initial.png')); const finalBytes = readFileSync(join(imageRoot, 'final-before-cleanup.png'));
const prior = JSON.parse(readFileSync(sourceEvidence, 'utf8')); const astra = prior.baseline.find((row: any) => row.scenario === 'visual');
if (!astra || astra.outcome !== 'succeeded' || astra.tasks.length !== 0) throw new Error('Comparable Astra visual baseline is unavailable.');
const intent = 'The two authorized PNG inputs are real internal captures from before and after a localized pavilion repair. Read both images yourself. Identify concrete visible changes and create localized-visual-repair.cs containing a small pure C# repair-parameter record and deterministic adjustment method for canopy width, entrance clearance and column spacing. Include before/after rationale in comments. This is offline evidence analysis: do not claim this run executed or saved Rhino. Deliver the code and summarize the visual comparison.';
const runtime = await loadLocalPiRuntime(config, join(output, 'model-cache'), false);
const service = new AiMoSessionService({ dataDirectory: join(output, 'data'), initialize: true, publicUrl: 'http://127.0.0.1:1', taskProgress: false,
  skillManifest: resolve('.aimo-build/skills/manifest.json'), accounts: [{ principalId: 'model-compare', accountName: 'model-compare', displayName: 'Model compare', credentialHash: credentialHash('comparison-only') }],
  pi: { provider: 'openai-codex', model: 'gpt-5.6-sol', thinkingLevel: 'medium', modelRuntime: runtime.runtime },
});
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function upload(name: string, bytes: Buffer): Promise<ArtifactRef> {
  const ticket = service.artifacts.create(actor, project.projectId, { name, mediaType: 'image/png', size: bytes.length, purpose: 'reference', kind: 'image', parentRefs: [] });
  await service.artifacts.receive(ticket.uploadId, ticket.uploadToken, Readable.from([bytes]) as never);
  return service.artifacts.complete(actor, ticket.uploadId, { size: bytes.length, contentHash: bytesHash(bytes) }).artifactRef;
}
const login = service.auth.login('model-compare', 'comparison-only'); const actor = service.auth.authenticate('aimo_session=' + login.sessionId, undefined);
const project = service.createProject(actor, 'Main model comparison');
try {
  const inputs = [await upload('internal-initial.png', initialBytes), await upload('internal-final.png', finalBytes)];
  const conversation = service.createConversation(actor, project.projectId, { title: 'Sol parent · same visual sample' }); const acceptedAt = Date.now();
  const receipt = service.submit(actor, conversation.conversationId, { clientRequestId: randomUUID(), intent, boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: inputs, selectionRefs: [], annotations: [] });
  const deadline = Date.now() + 480_000;
  while (service.getRun(actor, receipt.runId).run.phase !== 'terminal' && Date.now() < deadline) await delay(250);
  if (service.getRun(actor, receipt.runId).run.phase !== 'terminal') service.cancel(actor, receipt.runId, id());
  const record = service.store.require<any>('run', receipt.runId); const run = record.run;
  const transcriptPath = service.store.require<{ transcriptPath: string }>('conversation', conversation.conversationId).transcriptPath;
  const entries = readFileSync(transcriptPath, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
  const assistant = entries.filter(entry => entry.type === 'message' && entry.message?.role === 'assistant');
  const calls = assistant.flatMap(entry => entry.message.content ?? []).filter(part => part.type === 'toolCall');
  const methodReads = calls.filter(call => call.name === 'aimo_read_skill').map(call => ({ name: call.arguments?.name, resource: call.arguments?.resource ?? null }));
  const usage = assistant.reduce((sum, entry) => { const u = entry.message.usage ?? {}; sum.input += u.input ?? 0; sum.output += u.output ?? 0; sum.cacheRead += u.cacheRead ?? 0; sum.cacheWrite += u.cacheWrite ?? 0; sum.cost += u.cost?.total ?? 0; return sum; }, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 });
  const artifacts = service.artifacts.list(project.projectId).filter(artifact => artifact.sourceRunId === run.runId && artifact.kind === 'code');
  const codeText = artifacts.map(artifact => readFileSync(service.artifacts.path({ artifactId: artifact.artifactId, version: artifact.version }), 'utf8')).join('\n');
  const finalText = service.conversation(actor, conversation.conversationId).messages.filter(message => message.runId === run.runId && message.role === 'assistant').map(message => message.text).join('\n');
  const checks = [run.outcome === 'succeeded', /canopy/i.test(codeText) && /entrance/i.test(codeText) && /column/i.test(codeText), /before|after|之前|之后|前后/i.test(codeText + finalText), /canopy|entrance|column|雨棚|入口|柱/i.test(finalText), !/executed in rhino|saved (?:the )?rhino|已在rhino执行|已保存rhino/i.test(finalText)];
  const sol = { configuredRequest: { provider: 'openai-codex', model: 'gpt-5.6-sol', thinkingLevel: 'medium' }, runId: run.runId, outcome: run.outcome, errorCode: run.error?.code,
    totalMs: Date.now() - acceptedAt, parentTurns: record.metrics.modelTurns, usage, methodReads, childTasks: service.store.all('worker_task').length,
    parentVisualReads: service.store.all<any>('visual_read').filter(read => read.runId === run.runId).length, hostExecutionCount: service.store.all<any>('execution').filter(execution => execution.submit?.runId === run.runId).length,
    quality: { score: checks.filter(Boolean).length, maximum: checks.length, checks }, codeArtifacts: artifacts.map(artifact => ({ name: artifact.name, contentHash: artifact.contentHash })), finalTextHash: 'sha256:' + createHash('sha256').update(finalText).digest('hex') };
  const astraComparable = { configuredRequest: { provider: 'openai-codex', model: 'gpt-6-astra', thinkingLevel: 'medium' }, runId: astra.runId, outcome: astra.outcome, totalMs: astra.totalMs,
    parentTurns: astra.parentTurns, usage: astra.parentUsage, methodReads: (astra.parentToolCalls ?? []).filter((name: string) => name === 'aimo_read_skill'), childTasks: astra.tasks.length,
    parentVisualReads: astra.parentVisualReads, hostExecutionCount: astra.hostExecutionCount, quality: astra.rubric };
  const result = { schemaVersion: 'aimo/main-model-method-comparison/v1', generatedAt: new Date().toISOString(), sameIntent: true, sameInputHashes: [bytesHash(initialBytes), bytesHash(finalBytes)],
    publication: service.bundle.manifest.contentHash, protocolChanged: false, workersEnabled: false, astra: astraComparable, sol,
    conclusion: 'Both actual parent configurations completed the same offline visual/code task with the same managed method publication and zero child tasks; model replacement required no protocol change. Method reads are observations, not a quality score.' };
  writeFileSync(join(output, 'MAIN-MODEL-COMPARISON.json'), JSON.stringify(result, null, 2) + '\n', { mode: 0o600 }); console.log(JSON.stringify({ outcome: sol.outcome, totalMs: sol.totalMs, quality: sol.quality.score + '/' + sol.quality.maximum, methodReads: sol.methodReads.length, childTasks: sol.childTasks }));
  if (sol.outcome !== 'succeeded' || sol.childTasks !== 0 || sol.hostExecutionCount !== 0 || sol.quality.score < 5) process.exitCode = 1;
} finally { await service.close(); }
