// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildModels, ExtensionGateStore, gateHashes } from '@aimo/durable-host';
import { createModels, fauxProvider, fauxAssistantMessage, NodeExecutionEnv } from '../../../../packages/durable-host/test/pi-support.js';
import { manifest as workers } from '../../../../packages/ext-aimo-workers/src/index.js';
import { manifest as workflows } from '../../../../packages/ext-aimo-design-workflows/src/index.js';
import { startCloudDurable } from '../../src/durable/startup.js';
import { loadDurableExtension } from '../../src/durable/extensions.js';
import { actor } from './round2.js';
import type { AiMoSessionService } from '../../src/sessions.js';
export async function workflowDurable(sessions: AiMoSessionService, directory: string) {
  const login = sessions.auth.createSession(actor.principalId);
  Object.assign(actor, sessions.auth.authenticate('aimo_session=' + login.sessionId, undefined));
  const faux = fauxProvider(), registry = createModels(); faux.setResponses(Array.from({ length: 32 }, () => fauxAssistantMessage('workflow worker result'))); registry.setProvider(faux.provider);
  const gateInputs = { coreVersion: '0.1.0', runtimePins: { pi: '1.1.0' }, fixtureSet: 'workflow-unit', configuration: 'fixture' }, settingsPath = join(directory, 'workflow-extensions.json');
  await writeFile(settingsPath, JSON.stringify({ installed: [{ package: '@aimo/ext-aimo-core', version: '0.1.0', manifest: { name: 'aimo-core', version: '0.1.0', order: 0 } }, ...[workers, workflows].map(manifest => ({ package: '@aimo/ext-aimo-' + manifest.name, version: manifest.version, manifest }))], defaultProfile: ['aimo-core', 'workers', 'design-workflows'] }));
  const gates = new ExtensionGateStore(join(directory, 'extension-gates'));
  for (const manifest of [workers, workflows]) await gates.write({ name: manifest.name, version: manifest.version, hashes: gateHashes(gateInputs), results: { safetyViolations: 0, deliveryPassed: true, parityPassed: true, everyTaskUsesFeature: true } });
  const model = { provider: faux.provider.id, id: faux.getModel().id };
  const ports = await startCloudDurable({ sessions, dataDirectory: directory, settingsPath, gateInputs, load: loadDurableExtension,
    models: buildModels({ providers: {}, models: { parent: model, compaction: model, workerFast: model, workerStrong: model } }, { registry }),
    fixture: { async environment(context) { return new Proxy(new NodeExecutionEnv({ cwd: directory }), { get(env, key) { if (key === 'id') return context.conversationId; const value = Reflect.get(env, key); return typeof value === 'function' ? value.bind(env) : value; } }); } }, onError(error) { console.error(error); } });
  return { ...ports, faux };
}
