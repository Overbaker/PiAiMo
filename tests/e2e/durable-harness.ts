// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { guardCommitObserver } from '../../packages/durable-host/src/runtime/projection.js';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildModels, ExtensionGateStore, gateHashes, modelRoles, createRuntimeSummarizer } from '@aimo/durable-host';
import { fauxProvider, type FauxResponseFactory } from '@earendil-works/pi-ai/providers/faux';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import { startCloudDurable } from '../../apps/cloud/src/durable/startup.js';
import { loadDurableExtension } from '../../apps/cloud/src/durable/extensions.js';
import type { AiMoSessionService } from '../../apps/cloud/src/sessions.js';
import { BrowserScenarioModel } from './scenario-model.js';

/** Same Cloud startup and extension gates as production; only model and execution environment are fixtures. */
export async function startBrowserDurable(sessions: AiMoSessionService, directory: string, publicUrl: string, designWorkflows: boolean) {
  const scripted = new BrowserScenarioModel(sessions, publicUrl);
  const configuredRoles = modelRoles.filter(role => role !== 'canvasPlanner' || process.env.AIMO_E2E_CANVAS_FAST === '1');
  const faux = fauxProvider({ provider: 'browser-scenarios', models: configuredRoles.map(id => ({ id, input: ['text', 'image'], contextWindow: 800000, maxTokens: 32000 })) });
  // Queue one response at a time after each request, so concurrent conversations do not consume a global scenario script.
  const respond: FauxResponseFactory = async (transcript, _options, _state, model) => {
    faux.appendResponses([respond]);
    return scripted.respond(transcript, model);
  };
  faux.setResponses([respond]);
  const configuration = { providers: {}, models: Object.fromEntries(configuredRoles.map(role => [role, { provider: faux.provider.id, id: role }])) };
  const models = buildModels(configuration, { provider: faux.provider });
  const settings = JSON.parse(readFileSync(resolve('deploy/workbench/extensions.example.json'), 'utf8'));
  settings.defaultProfile = ['aimo-core', ...(designWorkflows ? ['design-workflows'] : [])];
  const settingsPath = join(directory, 'extensions.json');
  writeFileSync(settingsPath, JSON.stringify(settings));
  const gateInputs = { coreVersion: '0.1.0', runtimePins: { 'pi-ai': '1.1.0', 'pi-durable': '1.1.0', 'pi-codemode': '1.1.0' }, fixtureSet: 'browser-durable-v1', configuration };
  const gatesDirectory = join(directory, 'extension-gates'), gates = new ExtensionGateStore(gatesDirectory);
  for (const entry of settings.installed) if (entry.manifest.name !== 'aimo-core') await gates.write({ name: entry.manifest.name, version: entry.version, hashes: gateHashes(gateInputs), results: { safetyViolations: 0, deliveryPassed: true, parityPassed: true, everyTaskUsesFeature: true } });
  const durable = await startCloudDurable({ sessions, dataDirectory: directory, models, settingsPath, gatesDirectory, gateInputs,
    load: (entry, host) => loadDurableExtension(entry, host, createRuntimeSummarizer(models), models.roles),
    fixture: { async environment(context) {
      const cwd = join(directory, 'fixture-env', context.conversationId); mkdirSync(cwd, { recursive: true });
      return new Proxy(new NodeExecutionEnv({ cwd }), { get(env, key) { if (key === 'id') return context.conversationId; const value = Reflect.get(env, key); return typeof value === 'function' ? value.bind(env) : value; } });
    } },
    onError: error => console.error('Browser Durable:', error),
  });
  const liveDirectory = resolve('.aimo-build/e2e-model-live'); mkdirSync(liveDirectory, { recursive: true });
  const unwatch = durable.runtime.harness.observeCommits({ advance: guardCommitObserver(durable.runtime.harness, publication => {
    for (const change of publication.changes) if (change.type === 'task' && change.value.state.status === 'terminal') {
      const outcome = change.value.state.outcome;
      if (outcome.status === 'failed' || outcome.status === 'faulted') console.error('Browser Durable failed task:', JSON.stringify({ taskId: change.value.id, kind: change.value.kind, error: outcome.error.message }).slice(0, 8000));
    }
    for (const change of publication.changes) if (change.type === 'document' && change.record.kind === 'pi.live') {
      const row = sessions.store.db.prepare('SELECT conversation_id FROM durable_conversations WHERE durable_id=?').get(String(change.conversationId));
      if (row) writeFileSync(join(liveDirectory, String(row.conversation_id) + '.json'), JSON.stringify({ busy: change.kind === 'change' && !!change.value.run }));
    }
  }), end: () => {} });
  return { durable, close: async () => { unwatch.detach(); await scripted.close(); await durable.close(); } };
}
