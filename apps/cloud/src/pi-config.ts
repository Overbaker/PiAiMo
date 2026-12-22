// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { register } from 'tsx/esm/api';
import { EmbeddedPi, projectTranscript } from './pi.js';
import type { CompactionSetting } from './compaction-model.js';
import type { PiFactory, PiOpenOptions, PiSession } from './pi.js';
import { join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ModelRuntime, VERSION } from '@earendil-works/pi-coding-agent';
import { getCurrentSystemPrompt, getCurrentTools } from '@earendil-works/pi-ai/utils/transcript';
import type { CreateAgentSessionOptions } from '@earendil-works/pi-coding-agent';

type ThinkingLevel = NonNullable<CreateAgentSessionOptions['thinkingLevel']>;
export interface LocalPiRuntime {
  runtime: ModelRuntime;
  provider: string;
  model: string;
  thinkingLevel: ThinkingLevel;
  metadata: Record<string, unknown>;
}

/**
 * Reuse an explicitly configured service owner's
 * model/auth configuration without instantiating a Pi global resource loader.
 * OAuth refresh uses Pi's locked auth store; model caches belong to the service data volume.
 */
export async function loadLocalPiRuntime(agentDirectory: string, cacheDirectory: string, captureModelRequests = false, additionalProviders: readonly string[] = []): Promise<LocalPiRuntime> {
  const refuse = (code: string): never => { throw new Error(code); };
  try {
    const agentDir = realpathSync(agentDirectory);
    const cacheDir = resolve(cacheDirectory);
    // A caller cannot accidentally redirect cache writes into the source config.
    if (cacheDir === agentDir || cacheDir.startsWith(agentDir + sep)) refuse('local_pi_cache_directory_invalid');
    mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
    const realCacheDir = realpathSync(cacheDir);
    if (realCacheDir === agentDir || realCacheDir.startsWith(agentDir + sep)) refuse('local_pi_cache_directory_invalid');
    const settingsPath = join(agentDir, 'settings.json');
    const authPath = join(agentDir, 'auth.json');
    const modelsPath = join(agentDir, 'models.json');
    const settings = JSON.parse(readFileSync(settingsPath, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>;
    const provider = settings.defaultProvider;
    const model = settings.defaultModel;
    if (typeof provider !== 'string' || !provider.trim() || typeof model !== 'string' || !model.trim()) throw new Error('local_pi_default_model_missing');
    const modelLevels = settings.modelThinkingLevels;
    const modelLevel = modelLevels && typeof modelLevels === 'object' && !Array.isArray(modelLevels)
      ? (modelLevels as Record<string, unknown>)[provider + '/' + model] : undefined;
    const thinking = modelLevel ?? settings.defaultThinkingLevel ?? 'medium';
    if (typeof thinking !== 'string' || !['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(thinking)) refuse('local_pi_thinking_level_invalid');
    if (!existsSync(authPath)) refuse('local_pi_auth_store_missing');

    // These are model configuration inputs only. Do not pass agentDir to
    // createAgentSession, SettingsManager.create, or DefaultResourceLoader.
    const runtime = await ModelRuntime.create({
      authPath, modelsPath: existsSync(modelsPath) ? modelsPath : null,
      modelsStorePath: join(realCacheDir, 'models-store.json'),
      allowModelNetwork: false, refreshOnCreate: false,
    });
    if (runtime.getError()) refuse('local_pi_model_configuration_invalid');
    const metadata: Record<string, unknown> = {
      sdkVersion: VERSION, provider, model, thinkingLevel: thinking,
      settingsPath, authPath, modelsPath: existsSync(modelsPath) ? modelsPath : null,
      cacheDirectory: realCacheDir, globalResourcesLoaded: false,
    };

    if (provider === 'antigravity' || additionalProviders.includes('antigravity')) {
      // The provider's optional debug mode writes request bodies outside its
      // cache directory. Refuse that mode without disclosing environment values.
      if (process.env.ANTIGRAVITY_DEBUG_DUMP === '1' || process.env.NOAGY_DEBUG_DUMP === '1') refuse('local_pi_debug_dump_must_be_disabled');
      const packageDir = realpathSync(join(agentDir, 'npm', 'node_modules', 'pi-antigravity'));
      const packagePath = join(packageDir, 'package.json');
      const manifest = JSON.parse(readFileSync(packagePath, 'utf8')) as { name?: string; version?: string };
      if (manifest.name !== 'pi-antigravity' || manifest.version !== '0.7.1') refuse('local_pi_provider_adapter_version_unsupported');
      const sourceDir = join(packageDir, 'src');
      const hash = createHash('sha256');
      hash.update(readFileSync(packagePath));
      const hashDirectory = (directory: string): void => {
        for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
          const path = join(directory, entry.name);
          if (entry.isDirectory()) hashDirectory(path);
          else if (entry.isFile()) { hash.update(relative(packageDir, path)); hash.update('\0'); hash.update(readFileSync(path)); hash.update('\0'); }
          else refuse('local_pi_provider_adapter_source_invalid');
        }
      };
      hashDirectory(sourceDir);
      // Import the provider implementation, never src/index.ts: its default
      // extension also prewarms TLS and registers image tools and commands.
      const moduleUrl = (path: string) => pathToFileURL(join(sourceDir, path)).href;
      const packageUrl = pathToFileURL(packageDir + sep).href;
      // Pi CLI normally supplies this peer virtually. In the embedded service,
      // resolve only this installed provider's pi-ai imports to the locked
      // workspace dependency; never modify global/user node_modules.
      const resolver = registerHooks({ resolve(specifier, context, nextResolve) {
        if (context.parentURL?.startsWith(packageUrl) && (specifier === '@earendil-works/pi-ai' || specifier.startsWith('@earendil-works/pi-ai/'))) {
          return nextResolve(import.meta.resolve(specifier), context);
        }
        return nextResolve(specifier, context);
      } });
      const providerLoader = register({ namespace: 'aimo-provider-' + randomUUID(), tsconfig: false });
      let imports: PromiseSettledResult<any>[];
      try {
        // Keep the resolver alive until every in-progress module import settles.
        imports = await Promise.allSettled([
          providerLoader.import(moduleUrl('auth/index.ts'), import.meta.url),
          providerLoader.import(moduleUrl('models/index.ts'), import.meta.url),
          providerLoader.import(moduleUrl('stream/index.ts'), import.meta.url),
          providerLoader.import(moduleUrl('client/index.ts'), import.meta.url),
        ]);
      } finally { resolver.deregister(); await providerLoader.unregister(); }
      const [auth, catalog, transport, client] = imports.map(result => result.status === 'fulfilled' ? result.value : refuse('local_pi_provider_adapter_import_failed'));
      catalog.setCatalogCachePathForTests(join(realCacheDir, 'antigravity-model-catalog.json'));
      const initialCatalog = catalog.loadInitialAntigravityCatalog();
      const modelRequests: { tools: string[]; parameterBytes: number }[] = [];
      if (captureModelRequests) metadata.modelRequests = modelRequests;
      runtime.registerProvider('antigravity', {
        name: catalog.PROVIDER_NAME, baseUrl: client.DEFAULT_ENDPOINT, api: transport.ANTIGRAVITY_API,
        models: initialCatalog.models, refreshModels: catalog.refreshAntigravityModels,
        oauth: { name: catalog.PROVIDER_NAME, login: auth.loginAntigravity, refreshToken: auth.refreshAntigravityToken, getApiKey: auth.getApiKey },
        streamSimple: (model, context, options) => {
          const legacyContext = { messages: context.messages.filter(message => message.role !== 'system'), systemPrompt: getCurrentSystemPrompt(context.messages), tools: getCurrentTools(context.messages) };
          if (captureModelRequests && modelRequests.length < 128) {
            const declarations = transport.convertTools(legacyContext.tools)?.flatMap((group: { functionDeclarations: { name: string }[] }) => group.functionDeclarations) ?? [];
            modelRequests.push({ tools: declarations.map((tool: { name: string }) => tool.name), parameterBytes: Buffer.byteLength(JSON.stringify(declarations)) });
          }
          return transport.streamAntigravity(model, legacyContext, options);
        },
      });
      metadata.providerAdapter = { name: manifest.name, version: manifest.version, sourceDirectory: sourceDir, sourceHash: 'sha256:' + hash.digest('hex'), globalExtensionEntrypointLoaded: false };
    }

    // refreshOnCreate=false avoids broad eager discovery, but leaves the auth
    // availability snapshot empty. Initialize the selected provider explicitly.
    const refresh = await runtime.refresh({ allowNetwork: false, providers: [...new Set([provider, ...additionalProviders])], signal: AbortSignal.timeout(30_000) });
    if (refresh.aborted || refresh.errors.has(provider) || runtime.getError()) refuse('local_pi_provider_refresh_failed');
    if (!runtime.getModel(provider, model)) refuse('local_pi_selected_model_unavailable');
    if (!runtime.hasConfiguredAuth(provider)) refuse('local_pi_selected_provider_not_authenticated');
    return { runtime, provider, model, thinkingLevel: thinking as ThinkingLevel, metadata };
  } catch (error) {
    if (error instanceof Error && /^local_pi_[a-z_]+$/.test(error.message)) throw error;
    // Source parser, OAuth and provider errors may carry URLs or account detail.
    throw new Error('local_pi_runtime_initialization_failed');
  }
}

/** Loading the login page or history must not require a live model provider.
 * One factory owns one model runtime; each opened Pi session owns its resources.
 * Configuration changes take effect after a service restart. Failed loading can
 * be retried by a later explicit run, never by a background prompt loop. */
export class ConfiguredPi implements PiFactory {
  private pending?: Promise<LocalPiRuntime>;
  /** `compaction`: the parent compaction model parsed from the service environment (`parseCompactionConfig`). */
  constructor(readonly agentDirectory: string, readonly cacheDirectory: string, readonly workerProviders: readonly string[] = [], readonly compaction?: CompactionSetting) {}
  history(path: string) { return projectTranscript(path); }
  /** Loaded once and shared by every session and by one-off gate calls; a failed load is retried on the next use. */
  private load(): Promise<LocalPiRuntime> {
    this.pending ??= loadLocalPiRuntime(this.agentDirectory, this.cacheDirectory, false, this.workerProviders).catch(error => { this.pending = undefined; throw error; });
    return this.pending;
  }
  async runtime(): Promise<ModelRuntime> { return (await this.load()).runtime; }
  async open(options: PiOpenOptions): Promise<PiSession> {
    const configured = await this.load();
    return new EmbeddedPi({ modelRuntime: configured.runtime, provider: configured.provider, model: configured.model, thinkingLevel: configured.thinkingLevel, ...(this.compaction ? { compaction: this.compaction } : {}) }).open(options);
  }
}
