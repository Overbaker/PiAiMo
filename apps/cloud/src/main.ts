// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { cloudLifecycle } from './lifecycle.js';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseJson } from '@aimo/contracts';
import { credentialHash } from './auth.js';
import { CloudHttp } from './http.js';
import { readCSharpBuildProfile } from './design-workflows/code-package-build-http.js';
import { AiMoSessionService } from './sessions.js';
import { readStorageLimits } from './storage-limits.js';
import { projectTranscript } from './pi.js';
import { fail } from './store.js';
import { readGoogleConfiguration } from './google-login.js';
import { resolveCompileSidecar } from './subagents/compile-sidecar.js';
import { readKnowledgeConfiguration } from './knowledge/service.js';
import { AccountConfigurationReloader, readAccounts } from './account-configuration.js';
import { hostDeliveryEnabled } from './decisions/host-delivery.js';
import { createProjectSandbox, sandboxConfigFromEnv } from './sandbox/index.js';
import { configuredDurableRunner } from './durable/docker-runner.js';
import { readModelConfiguration } from './durable/model-configuration.js';
import { ProjectWorkspace, projectWorkspaceEnabled } from './workspace/index.js';

if (process.argv.includes('--hash-credential')) {
  process.stdout.write(credentialHash(readFileSync(0, 'utf8').trimEnd()) + '\n');
} else {
  if (process.env.AIMO_DURABLE_ENABLED === '0' || process.env.AIMO_DEFAULT_RUNTIME !== undefined) throw new Error('Legacy runtime configuration is unsupported.');
  const lifecycle = cloudLifecycle({ exit: code => process.exit(code), report: error => process.stderr.write(`AiMo shutdown: ${String(error)}\n`) });
  process.on('SIGTERM', () => lifecycle.stop()); process.on('SIGINT', () => lifecycle.stop());
  const accountsPath = process.env.AIMO_ACCOUNTS_FILE;
  if (!accountsPath) throw new Error('AIMO_ACCOUNTS_FILE must point to administrator-provisioned accounts with scrypt credential hashes.');
  const publicUrl = process.env.AIMO_PUBLIC_URL ?? 'http://127.0.0.1:3000';
  const dataDirectory = resolve(process.env.AIMO_DATA_DIR ?? './.aimo-cloud');
  const configDirectory = process.env.AIMO_PI_CONFIG_DIR;
  const google = readGoogleConfiguration(process.env.AIMO_GOOGLE_CLIENT_FILE);
  const codePackageBuildProfile = readCSharpBuildProfile(process.env.AIMO_CSHARP_BUILD_PROFILE_FILE);
  const knowledge = readKnowledgeConfiguration(process.env.AIMO_KNOWLEDGE_CONFIG);
  // Say out loud whether candidates will actually be compile-checked. A release that cannot verify its
  // own reference set still serves; operators should not have to infer that from silence.
  const compileCheck = resolveCompileSidecar(resolve(import.meta.dirname, '../../..'));
  process.stdout.write(`AiMo candidate compile check: ${compileCheck.status}${compileCheck.reason ? ` (${compileCheck.reason})` : ''}.\n`);
  const deliveryGateEnabled = hostDeliveryEnabled(process.env);
  // Project folders + sandboxed Pi built-in tools (aimo-ai-native-workstudio). The single construction point of the
  // project sandbox; AIMO_PROJECT_WORKSPACE=0 restores the previous behaviour exactly.
  const sandboxConfiguration = sandboxConfigFromEnv({ dataDirectory });
  const workspaceEnabled = projectWorkspaceEnabled(process.env, sandboxConfiguration.enabled);
  if (workspaceEnabled && !sandboxConfiguration.enabled) throw new Error('AIMO_PROJECT_WORKSPACE=1 requires the project sandbox; AIMO_SANDBOX_ENABLED disables it.');
  const projectSandbox = workspaceEnabled ? createProjectSandbox(sandboxConfiguration) : undefined;
  const projectWorkspace = projectSandbox ? new ProjectWorkspace(projectSandbox) : undefined;
  process.stdout.write(`AiMo project workspace: ${projectWorkspace ? 'enabled (' + sandboxConfiguration.image + ')' : 'disabled'}.\n`);
  const service = new AiMoSessionService({ dataDirectory, hostDeliveryEnabled: deliveryGateEnabled, ...(process.env.AIMO_EXPERIENCE_AUTO === '0' ? { experience: { enabled: false } } : {}), ...(projectWorkspace ? { projectWorkspace } : {}), compileSidecar: compileCheck.sidecar, initialize: process.argv.includes('--initialize'), publicUrl, accounts: readAccounts(accountsPath), skillManifest: process.env.AIMO_SKILL_MANIFEST ?? resolve('.aimo-build/skills/manifest.json'), piFactory: { history: projectTranscript, async open() { return fail(410, 'runtime_unsupported', 'capability', 'Legacy model execution is unavailable.'); } }, knowledge, ...readStorageLimits(process.env) });
  const durable = await (async () => {
    try {
      const { buildModels, parseModelRoles, FileModelCredentials, createRuntimeSummarizer } = await import('@aimo/durable-host');
      const { startCloudDurable } = await import('./durable/startup.js');
      const { loadDurableExtension } = await import('./durable/extensions.js');
      const modelsPath = process.env.AIMO_DURABLE_MODELS_FILE ?? join(configDirectory ?? '/var/lib/aimo-model', 'models.json');
      const configuration = readModelConfiguration(modelsPath);
      const extensionSettings = parseJson<{ models?: unknown }>(readFileSync(process.env.AIMO_EXTENSIONS_CONFIG ?? '/etc/aimo/extensions.json', 'utf8'));
      const models = buildModels(configuration, { credentials: new FileModelCredentials(join(configDirectory ?? '/var/lib/aimo-model', 'auth.json')),
        ...(extensionSettings.models === undefined ? {} : { roles: parseModelRoles(extensionSettings.models) }) });
      return await startCloudDurable({ sessions: service, dataDirectory, models, runner: configuredDurableRunner(sandboxConfiguration),
        compositionPolicyPath: process.env.AIMO_WORKER_CONFIG ?? (existsSync('/etc/aimo/workers.json') ? '/etc/aimo/workers.json' : undefined),
        settingsPath: process.env.AIMO_EXTENSIONS_CONFIG ?? '/etc/aimo/extensions.json',
        gatesDirectory: process.env.AIMO_EXTENSION_GATES_DIR ?? '/etc/aimo/extension-gates',
        gateInputs: { coreVersion: '0.1.0', runtimePins: { 'pi-ai': '1.5.0', 'pi-durable': '1.5.0', 'pi-codemode': '1.5.0' },
          fixtureSet: process.env.AIMO_EXTENSION_FIXTURE_SET ?? 'unreleased', configuration },
        load: (entry, host) => loadDurableExtension(entry, host, createRuntimeSummarizer(models), models.roles),
        onSessionFailed: () => lifecycle.stop(true), onError: error => process.stderr.write(`AiMo Durable: ${error instanceof Error ? error.message : String(error)}\n`) });
    } catch (error) { await service.close(); throw error; }
  })();
  const server = new CloudHttp(service, { ...(durable ? { durable } : {}), publicUrl, localFileTransfer: process.env.AIMO_LOCAL_FILE_TRANSFER === '1', webRoot: process.env.AIMO_WEB_ROOT, google, designWorkflows: true, codePackageBuildProfile, ...(projectWorkspace ? { projectWorkspace } : {}) });
  const accountConfiguration = new AccountConfigurationReloader(accountsPath, service.auth, {
    reloaded: count => process.stdout.write(`AiMo account configuration reloaded (${count} accounts).\n`),
    rejected: () => process.stderr.write('AiMo account configuration reload rejected; keeping the previous configuration.\n'),
  });
  lifecycle.attach({ stopAdmission: () => { accountConfiguration.close(); server.stopAdmission(); }, close: () => server.close() });
  if (!lifecycle.stopping) {
    await server.listen(Number(process.env.AIMO_PORT ?? 3000), process.env.AIMO_BIND_HOST ?? '127.0.0.1');
    if (!lifecycle.stopping) {
      accountConfiguration.start();
      process.stdout.write('AiMo cloud listening; protocol aimo/v1, Pi SDK 1.5.0.\n');
    }
  }
}
