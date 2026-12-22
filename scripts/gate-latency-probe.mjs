#!/usr/bin/env node
// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/**
 * One-off latency probe for the fast-tier decision gates (experience_capture, generation_options).
 *
 * Loads the model runtime exactly like the Cloud (`AIMO_PI_CONFIG_DIR`, cache under `AIMO_DATA_DIR/model-cache`,
 * `AIMO_WORKER_CONFIG` for the fast tier) and makes a few `completeSimple` calls with gate-sized prompts. It prints
 * latencies, the model id and answer sizes only — never credentials, never the answer text.
 *
 * Run it as the service user so a token refresh writes the auth store with the right owner, e.g.:
 *   set -a; . /etc/aimo/cloud.env; set +a
 *   AIMO_CLOUD_DIST=/opt/aimo/current/apps/cloud/dist runuser -u aimo-cloud --preserve-environment -- \
 *     bash -c 'cd /opt/aimo/current && node --input-type=module' < scripts/gate-latency-probe.mjs
 * As another user (root), point AIMO_PROBE_CACHE_DIR at a scratch directory so no root-owned file lands in the
 * service's model cache, and check the provider token is far from expiry (a refresh would rewrite auth.json).
 * Options (env): AIMO_PROBE_CALLS (default 3), AIMO_PROBE_REASONING (default minimal), AIMO_PROBE_DEFAULT_CALLS
 * (calls without a reasoning option, default 1), AIMO_PROBE_IMAGE=0 to skip the image (generation_options) calls.
 */
import { join, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';

const dist = process.env.AIMO_CLOUD_DIST;
if (!dist) throw new Error('Set AIMO_CLOUD_DIST to a built apps/cloud/dist directory.');
for (const name of ['AIMO_PI_CONFIG_DIR', 'AIMO_WORKER_CONFIG', 'AIMO_DATA_DIR']) if (!process.env[name]) throw new Error(`${name} is not set (source /etc/aimo/cloud.env).`);
const load = (path) => import(pathToFileURL(join(dist, path)).href);
const { loadLocalPiRuntime } = await load('pi-config.js');
const { readWorkerConfiguration } = await load('subagents/config.js');
const { resolveGateModel, generationGatePrompt } = await load('decisions/generation-options.js');
const { captureGatePrompt } = await load('experience/gate.js');

const calls = Number(process.env.AIMO_PROBE_CALLS ?? 3), defaultCalls = Number(process.env.AIMO_PROBE_DEFAULT_CALLS ?? 1);
const reasoning = process.env.AIMO_PROBE_REASONING ?? 'minimal';
const workers = readWorkerConfiguration(process.env.AIMO_WORKER_CONFIG);
const ref = resolveGateModel(workers.policy);
if (!ref) throw new Error('No fast-tier model in the worker configuration.');
const providers = [...new Set(workers.policy.allowed.map(model => model.provider))];
const loadStarted = Date.now();
const { runtime } = await loadLocalPiRuntime(resolve(process.env.AIMO_PI_CONFIG_DIR), resolve(process.env.AIMO_PROBE_CACHE_DIR ?? join(process.env.AIMO_DATA_DIR, 'model-cache')), false, providers);
const model = runtime.getModel(ref.provider, ref.id);
if (!model || !runtime.hasConfiguredAuth(ref.provider)) throw new Error(`Fast-tier model ${ref.provider}/${ref.id} is not available with configured auth.`);
console.log(JSON.stringify({ model: `${model.provider}/${model.id}`, api: model.api, reasoningModel: !!model.reasoning, runtimeLoadMs: Date.now() - loadStarted }));

// A capture-sized run: a realistic intent, completion summary, executions, artifacts and worker purposes.
const capture = captureGatePrompt({
  runId: 'probe', projectId: 'probe', outcome: 'succeeded',
  intent: '在 Rhino 里按照参考图建立一个 12 层办公楼的体量模型，层高 3.9 米，首层 5.4 米，外立面做竖向遮阳百叶，间距 900，深度 450，然后导出 3dm 和一张轴测图。'.repeat(3),
  summary: 'Built the massing (12 floors, 3.9 m typical, 5.4 m ground), added vertical louvres at 900 mm spacing and 450 mm depth on the south and west facades through a Grasshopper definition, baked to layer AIMO::facade, exported the 3dm and an axonometric PNG. The first louvre attempt failed because the facade curves were not planar; projecting them to the facade plane fixed it.'.repeat(2),
  executions: Array.from({ length: 6 }, (_, i) => ({ executionId: `exec-${i}-probe-0000`, outcome: i === 2 ? 'failed' : 'succeeded', artifacts: i % 3 })),
  artifacts: ['massing.3dm', 'axonometric.png', 'louvres.gh', 'facade-report.json'],
  host: { targetKind: 'rhino', scope: 'document' },
  workers: ['Write the Grasshopper louvre definition', 'Review the facade parameters against the reference'],
});
const generation = generationGatePrompt({ cardTitle: 'facade-reference.png', mediaType: 'image/png', areaTitle: '立面研究', intent: '把这张立面参考图生成三维模型，放到画布上对比', linkPurposes: ['reference -> 立面研究'] });

function png(width, height) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buffer) => { let c = 0xffffffff; for (const byte of buffer) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const length = Buffer.alloc(4); length.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body)); return Buffer.concat([length, body, sum]); };
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 0;
  const rows = []; for (let y = 0; y < height; y++) { const row = Buffer.alloc(width + 1); for (let x = 0; x < width; x++) row[x + 1] = x > width / 4 && x < width * 3 / 4 && y > height / 5 ? (x % 8 < 2 ? 40 : 170) : 235; rows.push(row); }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}
const image = png(256, 256).toString('base64');

async function call(kind, level) {
  const prompt = kind === 'capture' ? capture : generation;
  const content = [{ type: 'text', text: prompt.user }, ...(kind === 'generation' ? [{ type: 'image', data: image, mimeType: 'image/png' }] : [])];
  const started = Date.now();
  try {
    const message = await runtime.completeSimple(model, { systemPrompt: prompt.system, messages: [{ role: 'user', content, timestamp: Date.now() }] },
      { maxTokens: kind === 'capture' ? 1200 : 400, ...(level ? { reasoning: level } : {}), signal: AbortSignal.timeout(120_000) });
    const text = message.content.filter(part => part.type === 'text').map(part => part.text).join('\n');
    return { kind, reasoning: level ?? 'default', ms: Date.now() - started, stop: message.stopReason, chars: text.length, json: text.includes('{'), outputTokens: message.usage?.output };
  } catch (error) { return { kind, reasoning: level ?? 'default', ms: Date.now() - started, error: String(error?.message ?? error).slice(0, 160) }; }
}
const results = [];
for (let i = 0; i < calls; i++) { const r = await call('capture', reasoning); results.push(r); console.log(JSON.stringify(r)); }
if (process.env.AIMO_PROBE_IMAGE !== '0') for (let i = 0; i < calls; i++) { const r = await call('generation', reasoning); results.push(r); console.log(JSON.stringify(r)); }
for (let i = 0; i < defaultCalls; i++) { const r = await call('capture', undefined); results.push(r); console.log(JSON.stringify(r)); }
const stats = (list) => { const ms = list.filter(r => !r.error).map(r => r.ms).sort((a, b) => a - b); return ms.length ? { n: ms.length, min: ms[0], median: ms[Math.floor(ms.length / 2)], max: ms.at(-1) } : { n: 0 }; };
console.log(JSON.stringify({ summary: {
  capture: stats(results.filter(r => r.kind === 'capture' && r.reasoning === reasoning)),
  generation: stats(results.filter(r => r.kind === 'generation')),
  captureDefaultReasoning: stats(results.filter(r => r.kind === 'capture' && r.reasoning === 'default')),
} }));
process.exit(0);
