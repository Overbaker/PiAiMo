// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Script } from 'node:vm';
import { randomUUID } from 'node:crypto';
import { loadLocalPiRuntime } from '../apps/cloud/src/pi-config.js';
import { KnowledgeProcess } from '../apps/cloud/src/knowledge/process.js';
import { PiWorkerRunner } from '@aimo/agent-orchestrator/pi';
import type { TaskRecord } from '@aimo/agent-orchestrator';
import { ExperienceMemory } from '../packages/experience-memory/src/runtime/index.js';
import { KnowledgeWorkerIndex } from '../packages/experience-memory/src/knowledge/index.js';
import { SqliteMemoryStore } from '../packages/experience-memory/src/sqlite/index.js';
import { RegisteredSources, ScopedPolicy, FileArtifacts, LocalCapacity } from '../packages/experience-memory/src/adapters/index.js';
import { hash } from '../packages/experience-memory/src/contracts/index.js';
import type { Scope, Source, Candidate, Policy, Usage } from '../packages/experience-memory/src/contracts/index.js';

const authDirectory = process.argv[2]; if (!authDirectory) throw new Error('Configured Pi directory required.');
const output = resolve(process.argv[3] ?? '.aimo-build/experience-evaluation-' + Date.now()); mkdirSync(output, { recursive: true });
const configured = await loadLocalPiRuntime(authDirectory, join(output, 'models'), false, ['antigravity']);
const model = { provider: 'antigravity', id: 'gemini-3.8-flash' };
const scope: Scope = { tenantId: 'evaluation', projectId: 'held-out', audience: 'project' };
const families = [
  { name: 'drawingUnits', rule: 'This project stores drawing lengths in centimeters. Inputs to this helper are meters. Return centimeters.', code: '(input) => input * 100', train: [1.25], tests: [0.7, 2.3, 4.5, 8.2] },
  { name: 'levelLabel', rule: 'Project level labels are one-based, start with L, and pad the number to two digits. Input is a zero-based index.', code: '(input) => "L" + String(input + 1).padStart(2, "0")', train: [0], tests: [2, 6, 11, 18] },
  { name: 'snapGrid', rule: 'Grid ties round away from zero, including negative values. Input has value and step. Return the snapped number.', code: '(input) => Math.sign(input.value) * Math.floor(Math.abs(input.value) / input.step + 0.5) * input.step', train: [{ value: -1.5, step: 1 }], tests: [{ value: -2.5, step: 1 }, { value: -7.5, step: 3 }, { value: -1.25, step: 0.5 }, { value: 3.5, step: 1 }] },
  { name: 'optionalWidth', rule: 'Use input.fallback only when input.width is null or undefined. Zero is a valid explicit width.', code: '(input) => input.width ?? input.fallback', train: [{ width: 0, fallback: 900 }], tests: [{ width: 0, fallback: 1200 }, { width: null, fallback: 750 }, { width: 0, fallback: 450 }, { width: 80, fallback: 1100 }] },
  { name: 'signedArea', rule: 'Project polygon signed area is positive for clockwise orientation and negative for counterclockwise. Input is an array of [x,y] vertices.', code: '(input) => -input.reduce((sum,p,i) => { const q = input[(i+1)%input.length]; return sum+p[0]*q[1]-q[0]*p[1]; },0)/2', train: [[[0,0],[1,0],[0,1]]], tests: [[[0,0],[3,0],[0,2]], [[0,0],[0,4],[2,4],[2,0]], [[1,1],[5,1],[5,3],[1,3]], [[0,0],[0,3],[4,0]]] },
];
function execute(code: string, input: unknown): unknown {
  if (code.length > 16000 || /\b(?:process|require|import|eval|Function|constructor|globalThis|fetch)\b|__proto__/.test(code)) throw new Error('unsupported_code');
  return new Script('(' + code + ')(JSON.parse(' + JSON.stringify(JSON.stringify(input)) + '))').runInNewContext({}, { timeout: 100 });
}
const sources = new RegisteredSources(), policies = new ScopedPolicy(), training = new Map<string, Candidate>();
const policy: Policy = { revision: 1, enabled: true, autoPublish: true, resumeInterrupted: false, model, inputTokens: 24000, outputTokens: 4096, timeoutMs: 60000, maxAttempts: 1, dailyCost: 5, attemptCostLimit: 1, debounceMs: 0, staleDays: 30, archiveDays: 90, maintenanceMs: 86400000 };
policies.set(scope, policy);
for (const family of families) {
  const text = family.name + ': ' + family.rule + '\nVerified source implementation: ' + family.code + '\nTraining observations: ' + JSON.stringify(family.train.map(input => ({ input, output: execute(family.code, input) })));
  const ref = { id: family.name, revision: 1, hash: hash(text) };
  sources.add(scope, { ref, text, lineage: 'training-' + family.name, environment: { benchmark: 'v1' }, evidence: [{ kind: 'execution', status: 'pass' }] });
  training.set(family.name, { kind: 'case', identity: family.name, abstract: family.name + ': ' + family.rule, overview: family.rule, body: family.code, facts: [{ id: family.name, text: family.rule, sourceRefs: [ref] }], sourceRefs: [ref], environment: { benchmark: 'v1' }, limitations: ['Synthetic project conventions; not Rhino acceptance.'], outcome: 'success', visualRequired: false, generalized: false });
}
const store = new SqliteMemoryStore(join(output, 'memory.sqlite')), journal = new SqliteMemoryStore(join(output, 'index.sqlite'));
const worker = new KnowledgeProcess({ python: resolve('.aimo-build/knowledge-venv/bin/python'), script: resolve('services/knowledge/worker.py'), database: join(output, 'vectors.db'), model: 'BAAI/bge-small-zh-v1.5', revision: '7999e1d3359715c523056ef9478215996d62a620', dimension: 512, cache: resolve('.aimo-build/knowledge-models') });
const rows: any[] = []; let memory: ExperienceMemory | undefined;
try {
  const ping = await worker.request<{ profile: string }>('ping', {});
  memory = new ExperienceMemory(store, { source: { local: sources }, policy: { local: policies }, artifact: { local: new FileArtifacts(join(output, 'artifacts')) }, capacity: { local: new LocalCapacity() }, index: { real: new KnowledgeWorkerIndex(worker, journal, ping.profile, async () => {}) }, review: { training: { async review(req) { return { candidates: req.snapshot.sources.map(s => training.get(s.ref.id)!), usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 } }; } } } }, { revision: 1, mode: 'active', source: 'local', policy: 'local', artifact: 'local', capacity: 'local', index: 'real', review: 'training' });
  for (const [i, c] of [...training.values()].entries()) { const data = { version: 1 as const, scope, eventId: 'train-' + i, streamId: 'training', sequence: i+1, sourceRevision: 1, occurredAt: Date.now(), kind: 'completed' as const, sourceRefs: c.sourceRefs }; await memory.ingest({ ...data, payloadHash: hash(data) }); await memory.runNext(); }
  await memory.flushIndex(); const frozen = (await memory.list(scope)).items.map(m => ({ id: m.id, revision: m.revision }));
  const infer = async (instruction: string, context: string) => {
    const usage: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 }; let priced = true, calls = 0;
    const task: TaskRecord = { id: randomUUID(), batchId: 'eval', submissionKey: randomUUID(), payloadHash: hash(instruction + context), scope: { principalId: 'evaluation', projectId: 'held-out', conversationId: 'evaluation', runId: randomUUID() }, input: { instruction, inputRefs: [] }, requestedModel: model, resolvedModel: model, modelPolicyRevision: 'frozen-v1', modelVerification: 'unverified', state: 'running', revision: 1, acceptance: 'pending', queuedAt: Date.now(), usage, reservedTokens: 12000, priceIncomplete: true, steering: [] };
    const runner = new PiWorkerRunner({ runtime: configured.runtime, thinkingLevel: 'off', maxOutputTokens: 1500, maxTurns: 2, graceTurns: 0, environment: async () => ({ cwd: output, publicationHash: 'evaluation-v1', skills: [], tools: [], context }) });
    const start = Date.now();
    const result = await runner.run(task, AbortSignal.timeout(60000), event => { if (event.type === 'model-start' && ++calls > 1) throw new Error('single_call_limit'); if (event.type === 'model-end') { usage.input += event.usage.input; usage.output += event.usage.output; usage.cacheRead += event.usage.cacheRead; usage.cacheWrite += event.usage.cacheWrite; if (event.usage.cost === null) priced = false; else usage.cost! += event.usage.cost; } }, () => {});
    if (!priced) usage.cost = null;
    return { text: result.text, failure: result.failureCode, usage, ms: Date.now() - start };
  };
  for (let repeat = 0; repeat < 2; repeat++) for (const family of families) for (let variant = 0; variant < 4; variant++) {
    const input = family.tests[variant], expected = execute(family.code, input);
    for (const arm of repeat % 2 ? ['memory', 'baseline'] : ['baseline', 'memory']) {
      const recall = arm === 'memory' ? await memory.search(scope, family.name, { benchmark: 'v1' }, 5, 8000) : undefined;
      const relevant = recall?.hits.find(h => h.memory.abstract.startsWith(family.name + ':'));
      const guidance = relevant ? (await memory.read(scope, relevant.memory.id, 'detail') as { body: string; overview: string }) : undefined;
      const request = `Implement the project helper ${family.name} as a JavaScript function expression accepting input. The intended usage is ${family.name === 'drawingUnits' ? 'convert meters to project drawing units' : family.name === 'levelLabel' ? 'label a zero-based level index' : family.name === 'snapGrid' ? 'snap input.value to the input.step grid' : family.name === 'optionalWidth' ? 'normalize optional width with input.fallback' : 'compute project polygon signed area'}. Example input shape: ${JSON.stringify(input)}. Return only JSON {"code":"(input) => ..."}. No tools, imports or markdown.`;
      let result = await infer(request, guidance ? 'Frozen authorized project experience:\n' + guidance.overview + '\n' + guidance.body : 'No project experience is supplied. Use a reasonable conventional implementation.');
      let first = false, final = false, repairs = 0, code = '', diagnostic = '';
      const check = () => { try { code = JSON.parse(result.text.replace(/^\s*```(?:json)?\s*([\s\S]*?)```\s*$/, '$1')).code; const actual = execute(code, input); final = typeof expected === 'number' && typeof actual === 'number' ? Math.abs(actual - expected) < 1e-8 : actual === expected; diagnostic = JSON.stringify({ input, expected, actual }); } catch { final = false; diagnostic = 'Code was not valid JSON or a supported function expression.'; } };
      check(); first = final;
      const attempts = [result];
      if (!final) { repairs = 1; result = await infer(request + '\nCorrect the previous implementation using this validation result: ' + diagnostic + '\nPrevious code: ' + code, guidance ? guidance.overview + '\n' + guidance.body : ''); attempts.push(result); check(); }
      rows.push({ family: family.name, variant, repeat, arm, first, final, repairs, invalidRecall: arm === 'memory' && !relevant, ms: attempts.reduce((n, a) => n + a.ms, 0), inputTokens: attempts.reduce((n, a) => n + a.usage.input + a.usage.cacheRead + a.usage.cacheWrite, 0), outputTokens: attempts.reduce((n, a) => n + a.usage.output, 0), cost: attempts.some(a => a.usage.cost === null) ? null : attempts.reduce((n, a) => n + a.usage.cost!, 0), failure: result.failure });
      writeFileSync(join(output, 'ROWS.json'), JSON.stringify(rows, null, 2));
    }
    console.log(JSON.stringify({ completedPairs: rows.length / 2, plannedPairs: 40 }));
  }
  const summary = Object.fromEntries(['baseline', 'memory'].map(arm => { const set = rows.filter(r => r.arm === arm); return [arm, { n: set.length, firstSuccess: set.filter(r => r.first).length, finalSuccess: set.filter(r => r.final).length, repairs: set.reduce((n, r) => n + r.repairs, 0), meanMs: set.reduce((n, r) => n + r.ms, 0) / set.length, cost: set.reduce((n, r) => n + (r.cost ?? 0), 0), invalidRecall: set.filter(r => r.invalidRecall).length }]; }));
  const result = { synthetic: true, scope: 'Five verified project conventions; twenty held-out input tasks, two repeats, one bounded repair allowed.', model, profile: ping.profile, corpus: frozen, trainingExtraction: 'deterministic verified corpus; real inference used only for held-out evaluation', summary, passed: summary.memory.firstSuccess >= summary.baseline.firstSuccess && summary.memory.finalSuccess >= summary.baseline.finalSuccess };
  writeFileSync(join(output, 'RESULTS.json'), JSON.stringify(result, null, 2)); console.log(JSON.stringify(result)); if (!result.passed) process.exitCode = 1;
} finally { await memory?.close(); await worker.close(); store.close(); journal.close(); }
