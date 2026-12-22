// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { ifcSuggestions } from '../../apps/cloud/src/ifc/suggestions.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { AiMoSessionService } from '../../apps/cloud/src/sessions.js';
import { CloudHttp } from '../../apps/cloud/src/http.js';
import { credentialHash } from '../../apps/cloud/src/auth.js';
import { startBrowserDurable } from './durable-harness.js';
import { pdfConstraintWorkspace } from './pdf-constraint-fixture.js';
import { FAKE_TRIPO_KEY, FakeTripo } from '../../packages/hybrid-modeling/test/support/fake-tripo.js';
import type { GenerationGatePort } from '../../apps/cloud/src/decisions/generation-options.js';
import type { ExperienceGatePort } from '../../apps/cloud/src/experience/gate.js';

/** An uploaded image containing these bytes makes the scripted e2e gate fail (the UI then shows the fallback tier). */
export const FAKE_GATE_FALLBACK_MARKER = 'AIMO-E2E-GATE-FALLBACK';

// Test-only preconfigured identity. No real model or Windows device is invoked by these UI tests.
// GH archive facts: an operator-set AIMO_GH_ARCHIVE_READER (the real C# sidecar) wins; otherwise a
// replay of that reader's recorded output for the repository GH sample stands in (see the script).
if (!process.env.AIMO_GH_ARCHIVE_READER) {
  process.env.AIMO_GH_ARCHIVE_READER = resolve('tests/e2e/gh-archive-reader-replay.mjs');
  process.env.AIMO_DOTNET = process.execPath;
}
const directory = mkdtempSync(join(tmpdir(), 'aimo-browser-e2e-'));
const port = Number(process.env.AIMO_E2E_PORT ?? 38173);
const publicUrl = `http://127.0.0.1:${port}`;
// Canvas 11.8: an offline Tripo stand-in (local HTTP server replaying recorded shapes); never the real provider.
const fakeTripo = process.env.AIMO_E2E_HYBRID_TRIPO === '1' ? await new FakeTripo({ pollsBeforeDone: 2 }).start() : undefined;
// The generation_options gate is scripted (no model call): a component at 150k with a size hint; an image carrying the
// fallback marker gets no answer, so the UI shows the fallback path.
const scriptedGate: GenerationGatePort = async input => Buffer.from(input.image.data, 'base64').includes(FAKE_GATE_FALLBACK_MARKER) ? { unavailable: 'gate_failed' }
  : { text: JSON.stringify({ subject: 'component', faceTier: 150000, sizeHint: { width: 12, depth: 8, height: 6, confidence: 0.7 }, confidence: 0.9, reason: 'A facade element with legible joints.' }), model: 'e2e/scripted-fast' };
// Experience libraries: the experience_capture gate is scripted (no model call). Every finished run yields one
// project entry keyed by its whole intent (distinct intents stay distinct entries; the same intent supersedes).
const scriptedExperienceGate: ExperienceGatePort = async context => {
  const topic = createHash('sha256').update(context.intent.replace(/^\[E2E:[^\]]*\]\s*/, '')).digest('hex').slice(0, 12);
  return { text: JSON.stringify({ entries: [{ key: 'topic-' + topic, kind: 'worked', title: context.intent.replace(/^\[E2E:[^\]]*\]\s*/, '').slice(0, 80), summary: '测试门：' + (context.summary ?? context.intent).slice(0, 200), facts: ['e2e fact'], general: false, confidence: 0.9 }], reason: 'e2e scripted' }), model: 'e2e/scripted-fast' };
};
const service = new AiMoSessionService({
  dataDirectory: directory, initialize: true, publicUrl, taskProgress: true, experience: { enabled: true, backfill: false, gate: scriptedExperienceGate },
  ...(process.env.AIMO_E2E_PDF_CONSTRAINTS === '1' ? { projectWorkspace: pdfConstraintWorkspace(), compositionGate: async () => undefined } : {}),
  ...(fakeTripo ? { generationGate: scriptedGate, hybridModeling: { tripo: { apiKey: () => FAKE_TRIPO_KEY, baseUrl: fakeTripo.baseUrl, sleep: (ms: number) => new Promise<void>(r => setTimeout(r, Math.min(ms, 200))), config: { maxPolls: 60, pollIntervalMs: 100, maxPollIntervalMs: 200 } } } } : {}),
  piFactory: { history: () => [], async open() { throw new Error('Legacy browser execution is forbidden.'); } },
  accounts: [
    { principalId: 'browser-test-designer', accountName: 'designer', displayName: '本机浏览器验收', credentialHash: credentialHash('test-only-browser-credential') },
    // Keep the strict English interface walk independent of user-authored Chinese project names in other journeys.
    { principalId: 'browser-test-english', accountName: 'english-designer', displayName: 'English browser acceptance', credentialHash: credentialHash('test-only-browser-credential') },
  ],
});
const harness = await startBrowserDurable(service, directory, publicUrl, process.env.AIMO_E2E_DESIGN_WORKFLOWS === '1');
// IFC inference is scripted at its real Cloud port; the browser and host use actual routes/envelopes.
ifcSuggestions(service).configure({ fast: async input => ({ model: 'e2e/scripted-luna', text: JSON.stringify({ objects: input.objects.map(object => ({
  objectId: object.objectId, fingerprint: object.fingerprint, ifcClass: 'IfcColumn', predefinedType: 'COLUMN',
  name: object.name || 'Column', function: 'Load-bearing column', psets: [], confidence: 0.9, evidence: ['Layer and dimensions'], by: 'luna',
})) }) }) });
const server = new CloudHttp(service, { durable: harness.durable, publicUrl, webRoot: resolve('apps/web/dist'), designWorkflows: process.env.AIMO_E2E_DESIGN_WORKFLOWS === '1' });
// Keep service-owned background diagnostics in this isolated test's log, including composition settlement.
if (process.env.AIMO_E2E_PDF_CONSTRAINTS === '1') {
  let previous = '';
  setInterval(() => {
    const state = { seedErrors: service.store.all('brief_anchor_seed_error'), compositions: service.store.all('run_composition'), projectionErrors: service.store.all('canvas_projection_error') };
    const serialized = JSON.stringify(state);
    if (serialized !== previous && Object.values(state).some(values => values.length)) console.error('PDF brief diagnostics:', serialized);
    previous = serialized;
  }, 1000).unref();
}
await server.listen(port);
console.log('AiMo local browser-test server ready.');
let closing = false;
async function stop(): Promise<void> {
  if (closing) return;
  closing = true;
  await harness.close();
  await server.close();
  await fakeTripo?.close();
  rmSync(directory, { recursive: true, force: true });
}
process.on('SIGTERM', () => { void stop(); });
process.on('SIGINT', () => { void stop(); });
