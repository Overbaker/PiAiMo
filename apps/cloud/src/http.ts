// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { projectFolders, closeProjectFolders } from './project-folders/service.js';
import { AccountUsageReader } from './account-usage.js';
import { CaptureInbox } from './capture-inbox.js';
import { ifcSuggestions } from './ifc/suggestions.js';
import { IfcTagWrites } from './ifc/tag-writes.js';
import { readViewCapture } from './canvas/view-capture.js';
import { localAgents } from './local-agent/service.js';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse, Server } from 'node:http';
import { createReadStream, existsSync, realpathSync, statSync } from 'node:fs';
import { extname, isAbsolute, join, relative } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { assertContract, ContractValidationError, parseJson, routeRegistry } from '@aimo/contracts';
import type { AnchorPublishRequest, BoardPatch, CloseTrackingRequest, CloseTransferRequest, ConnectorPairRequest, CreateConversationRequest, InputResponseRequest, ProductEvent, ResumeRequest, TargetRecoveryRequest, RunIntent, SchemaName, UploadCompleteRequest, UploadRequest } from '@aimo/contracts';
import type { Actor, DeviceRecord } from './auth.js';
import { handleSnapshotRefreshHttp } from './host/snapshot-refresh.js';
import { DurableConversations, unwrapHost } from './durable/conversations.js';
import { ConversationModelRouter } from './durable/model-router.js';
import { RuntimeCutover } from './durable/conversations-cutover.js';
import { sharedConversationGate } from './host/commit-after-await.js';
import type { DurableHttpPorts, DurableRuntimeStartPort, SnapshotRefreshPort } from './durable/ports.js';
import type { ExecutionRecord, RunRecord, ConversationRecord } from './records.js';
import { AiMoSessionService } from './sessions.js';
import { CloudError, fail, now } from './store.js';
import { FaultLog, type FaultContext } from './diagnostics.js';
import { GoogleLogin, GoogleOidc, type GoogleConfiguration, type GoogleProvider } from './google-login.js';
import { DeviceLogin } from './device-login.js';
import { LocalTransfers } from './local-transfers.js';
import { recordKey } from './design-workflows/inputs.js';
import { workerTaskList } from './durable/workers.js';
import { workerPolicyDiagnostics } from './subagents/policy-projection.js';
import { requestCoverage } from './workflow-metrics.js';
import { summarizeTaskTrace } from './task-trace.js';
import { withProjectPreview } from './project-preview.js';
import { DesignWorkflowHttp, isDesignWorkflowOperation } from './design-workflows/http.js';
import type { CSharpBuildProfile } from './design-workflows/code-package-build.js';
import { ProjectFilesHttp, isProjectFilesOperation } from './workspace/project-files-http.js';
import { readDesignEvidenceHttp, readDesignStoryboardHttp, readDesignVerificationHttp } from './design-verification/http.js';
import { saveDesignStoryboard } from './design-verification/storyboard-save.js';
import type { ProjectWorkspace } from './workspace/index.js';
import type { ConnectorLoginStart, ConnectorLoginExchange, DeviceAuthorizationDecision, Project } from '@aimo/contracts';

export interface HttpOptions { publicUrl: string; webRoot?: string; maxJsonBytes?: number; google?: GoogleConfiguration; googleProvider?: GoogleProvider; faultLog?: FaultLog; designWorkflows?: boolean; codePackageBuildProfile?: CSharpBuildProfile; projectWorkspace?: ProjectWorkspace; localFileTransfer?: boolean; durable?: DurableHttpPorts; }
export class CloudHttp {
  private admissionClosed = false;
  private stopped?: Promise<void>;
  private readonly accountUsage: AccountUsageReader;
  readonly durable: DurableConversations;
  readonly runtimeCutover: RuntimeCutover;
  readonly model: ConversationModelRouter;
  private readonly runtimeStart?: DurableRuntimeStartPort;
  private readonly snapshotRefresh?: SnapshotRefreshPort;
  readonly server: Server;
  readonly faults: FaultLog;
  private readonly attempts = new Map<string, { count: number; reset: number }>();
  private readonly google?: GoogleLogin;
  private readonly deviceLogin: DeviceLogin;
  private readonly designWorkflows?: DesignWorkflowHttp;
  private readonly projectFiles: ProjectFilesHttp;
  readonly localTransfers: LocalTransfers;
  readonly captures?: CaptureInbox;
  private readonly ifcWrites?: IfcTagWrites;
  private readonly deviceInputCleanup?: NodeJS.Timeout;
  constructor(readonly service: AiMoSessionService, readonly options: HttpOptions) {
    this.accountUsage = new AccountUsageReader(service.store.databasePath);
    this.durable = new DurableConversations(service, options.durable);
    this.model = new ConversationModelRouter(service.services, this.durable);
    this.runtimeCutover = new RuntimeCutover(this.durable, options.durable?.cutover ?? {
      async abortLegacyRun() { fail(503, 'runtime_cutover_unavailable', 'capability', 'Legacy cutover ports are not configured.'); },
      async closeLegacyQuestions() { fail(503, 'runtime_cutover_unavailable', 'capability', 'Legacy cutover ports are not configured.'); },
    });
    this.runtimeStart = options.durable?.runtimeStart;
    this.snapshotRefresh = options.durable?.snapshotRefresh;
    const url = new URL(options.publicUrl);
    if (url.protocol !== 'https:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw new Error('A non-loopback cloud public URL must use HTTPS. Terminate TLS at the reverse proxy.');
    this.faults = options.faultLog ?? new FaultLog();
    this.server = createServer((request, response) => {
      // The context is filled in as `handle` learns route and actor, so a fault thrown at any
      // depth still names the call it came from.
      const fault: FaultContext = {};
      void this.handle(request, response, fault).catch(error => this.error(error, response, fault));
    });
    this.server.requestTimeout = 120_000; this.server.headersTimeout = 15_000; this.server.keepAliveTimeout = 5_000;
    this.service.devices.attach(this.server);
    // Resume durable consent cleanup on boot, even if its former user never opens a project again.
    projectFolders(service).start();
    const provider = options.googleProvider ?? (options.google ? new GoogleOidc(options.google, url.origin + '/api/v1/auth/google/callback') : undefined);
    if (provider) this.google = new GoogleLogin(service.store, service.auth, provider);
    this.deviceLogin = new DeviceLogin(service.store, service.auth, service.devices, url.origin);
    this.localTransfers = new LocalTransfers(service.store, service.auth, service.devices, url.origin, options.localFileTransfer === true, service.artifacts.maxFileBytes);
    if (options.localFileTransfer === true) { this.deviceInputCleanup = setInterval(() => { void this.localTransfers.reapLeases().catch(() => {}); }, 60_000); this.deviceInputCleanup.unref(); }
    if (options.designWorkflows === true) this.designWorkflows = new DesignWorkflowHttp(service, options.codePackageBuildProfile, this.model, options.durable?.workflows);
    this.projectFiles = new ProjectFilesHttp(service, options.projectWorkspace);
    if (this.designWorkflows) {
      this.captures = new CaptureInbox(service, this.designWorkflows.areas);
      this.ifcWrites = new IfcTagWrites(service, this.designWorkflows.documentActions);
      ifcSuggestions(service).configure({ apply: (job, ref, objects) => this.ifcWrites!.apply(job, ref, objects) });
      service.devices.capturePush = (deviceId, input) => this.captures!.push(deviceId, input);
      this.captures.received = (actor, projectId, areaId, record, stored) => { if (actor.kind === 'user') ifcSuggestions(service).enqueue({ actor, projectId, areaId, record, parentRefs: [stored.recordRef], trigger: 'capture' }); };
      service.devices.captureEffects = record => {
        void this.designWorkflows!.documentActions.suggestAdded(record).catch(error => service.store.put('ifc_effect_error', record.submit.executionId, { at: now(), message: error instanceof Error ? error.message : 'ifc_effect_failed' }));
      };
    }
  }
  private json(response: ServerResponse, status: number, value?: unknown, schema?: SchemaName): void {
    if (schema) assertContract(schema, value);
    response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    response.end(value === undefined ? undefined : JSON.stringify(value));
  }
  private error(error: unknown, response: ServerResponse, context: FaultContext = {}): void {
    if (!(error instanceof CloudError)) process.stderr.write(`AiMo request error: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
    const failure = error instanceof CloudError ? error : error instanceof ContractValidationError || error instanceof URIError || error instanceof TypeError ? new CloudError(400, 'invalid_contract', 'validation', 'Request does not match the published protocol.') : new CloudError(500, 'internal_error', 'storage', 'Service could not complete the request.');
    // Published protocol failures are the documented answer, not an incident: recording them
    // would bury the unattributable faults this log exists for. The same goes for the 400 that
    // a malformed request is mapped to. Only the anonymised 5xx leaves a caller with nothing
    // to act on, so only that one is recorded.
    if (!(error instanceof CloudError) && failure.status >= 500) this.faults.record(error, failure.error.traceId, context);
    if (response.headersSent) { response.destroy(); return; }
    this.json(response, failure.status, failure.error, 'ApiError');
  }
  private async body(request: IncomingMessage, capture = false): Promise<unknown> {
    const maximum = capture ? 12 * 1024 * 1024 : this.options.maxJsonBytes ?? 4_194_304;
    if (!request.headers['content-type']?.toLowerCase().startsWith('application/json')) fail(415, 'content_type_invalid', 'validation', 'JSON requests require application/json.');
    if (Number(request.headers['content-length'] ?? 0) > maximum) fail(413, 'request_too_large', 'validation', 'Request exceeds the JSON body limit.');
    const chunks: Buffer[] = []; let size = 0;
    for await (const chunk of request) { size += chunk.length; if (size > maximum) fail(413, 'request_too_large', 'validation', 'Request exceeds the JSON body limit.'); chunks.push(Buffer.from(chunk)); }
    return parseJson(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)), { maxBytes: maximum, ...(capture ? { maxStringLength: 11184812 } : {}) });
  }
  private origin(request: IncomingMessage): void {
    if (request.headers.origin && request.headers.origin !== new URL(this.options.publicUrl).origin) fail(403, 'origin_forbidden', 'auth', 'Request origin is not authorized.');
  }
  private actor(request: IncomingMessage, allowDevice: boolean): Actor {
    const actor = this.service.auth.authenticate(request.headers.cookie, request.headers.authorization, allowDevice);
    if (actor.kind === 'user' && !['GET', 'HEAD'].includes(request.method ?? '')) {
      this.origin(request);
      if (request.headers['x-csrf-token'] !== actor.csrfToken) fail(403, 'csrf_invalid', 'auth', 'Mutation requires the session CSRF token.');
    }
    return actor;
  }
  private numeric(value: string | null, minimum: number): number { if (!value || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < minimum) fail(400, 'parameter_invalid', 'validation', 'Numeric query parameter is invalid.'); return Number(value); }
  private rateLimit(request: IncomingMessage): void {
    const key = request.socket.remoteAddress ?? 'unknown'; const prior = this.attempts.get(key); const entry = prior && prior.reset > Date.now() ? prior : { count: 0, reset: Date.now() + 60_000 };
    if (!prior && this.attempts.size >= 10_000) fail(429, 'authentication_rate_limit', 'auth', 'Authentication admission capacity reached. Try later.');
    if (++entry.count > 12) fail(429, 'authentication_rate_limit', 'auth', 'Too many authentication attempts. Try later.'); this.attempts.set(key, entry);
    if (this.attempts.size > 10_000) for (const [address, attempt] of this.attempts) if (attempt.reset <= Date.now()) this.attempts.delete(address);
  }
  private projectView(actor: Actor, projectId: string): Project {
    const project = this.durable.settings.project(withProjectPreview(this.service.store, this.service.project(actor, projectId), ref => this.service.artifacts.get(ref)));
    const membership = actor.kind === 'user' ? this.service.store.get<{ role?: string }>('membership', actor.principalId + ':' + projectId) : undefined;
    return { ...project, canManageRuntime: actor.kind === 'user' && (membership?.role === undefined || ['owner', 'admin'].includes(membership.role)) };
  }
  private async handle(request: IncomingMessage, response: ServerResponse, fault: FaultContext = {}): Promise<void> {
    if (this.admissionClosed) fail(503, 'service_stopping', 'transport', 'Cloud is stopping.');
    const url = new URL(request.url ?? '/', this.options.publicUrl);
    if (request.method === 'GET' && url.pathname === '/api/v1/health') { this.json(response, 200, { status: 'ok', models: this.options.durable?.modelHealth?.() ?? {} }); return; }
    const pasteRoute = /^\/api\/v1\/projects\/([^/]+)\/areas\/([^/]+)\/captures$/.exec(url.pathname);
    if (pasteRoute && request.method === 'POST') {
      this.actor(request, false);
      if (!this.captures) fail(503, 'capture_cloud_unsupported', 'capability', '捕捉功能未启用 / Captures are not enabled.');
      const projectId = assertContract<string>('ProtocolId', decodeURIComponent(pasteRoute[1]!)), areaId = assertContract<string>('ProtocolId', decodeURIComponent(pasteRoute[2]!));
      const input = assertContract<import('@aimo/contracts').CapturePasteRequest>('CapturePasteRequest', await this.body(request, true));
      this.json(response, 200, this.captures.paste(this.actor(request, false), projectId, areaId, input)); return;
    }
    const captureRoute = /^\/api\/v1\/devices\/([^/]+)\/capture-destination$/.exec(url.pathname);
    if (captureRoute && ['PUT', 'DELETE'].includes(request.method!)) {
      const actor = this.actor(request, false), deviceId = assertContract<string>('ProtocolId', decodeURIComponent(captureRoute[1]!));
      if (!this.captures) fail(503, 'capture_cloud_unsupported', 'capability', 'Host captures are not enabled.');
      if (request.method === 'DELETE') { this.captures.deleteDestination(actor, deviceId, assertContract<string>('ProtocolId', url.searchParams.get('tabId'))); this.json(response, 204); }
      else {
        const input = await this.body(request) as { projectId: string; areaId: string; tabId: string; focusedAt?: string; renewal?: boolean };
        if (!input || Object.keys(input).some(key => !['projectId', 'areaId', 'tabId', 'focusedAt', 'renewal'].includes(key))) fail(400, 'capture_destination_invalid', 'validation', 'Choose a project, task area and tab.');
        this.json(response, 200, this.captures.setDestination(this.actor(request, false), deviceId, { projectId: input.projectId, areaId: input.areaId, tabId: input.tabId, focusedAt: input.focusedAt, renewal: input.renewal }));
      }
      return;
    }
    const ifcRoute = /^\/api\/v1\/projects\/([^/]+)\/ifc-suggestions(?:\/(undo|accept|dismiss|retry))?$/.exec(url.pathname);
    if (ifcRoute && ['GET', 'POST'].includes(request.method!)) {
      const actor = this.actor(request, false), projectId = assertContract<string>('ProtocolId', decodeURIComponent(ifcRoute[1]!));
      this.service.project(actor, projectId);
      if (request.method === 'GET') this.json(response, 200, { suggestions: ifcSuggestions(this.service).list(actor, projectId, url.searchParams.get('areaId') ?? undefined), jobs: ifcSuggestions(this.service).jobs(actor, projectId, url.searchParams.get('areaId') ?? undefined) });
      else {
        const input = await this.body(request) as Record<string, unknown>, current = this.actor(request, false);
        if (input.jobKey !== undefined && ['retry', 'dismiss'].includes(ifcRoute[2] ?? '')) {
          const jobKey = input.jobKey;
          if (typeof jobKey !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(jobKey)) fail(400, 'ifc_job_invalid', 'validation', 'Choose a suggestion job.');
          if (ifcRoute[2] === 'retry') await ifcSuggestions(this.service).retry(current, projectId, undefined, jobKey);
          else ifcSuggestions(this.service).dismissJob(current, projectId, jobKey);
          this.json(response, 204); return;
        }
        const ref = assertContract<import('@aimo/contracts').ArtifactRef>('ArtifactRef', input.recordRef ?? input.artifactRef);
        if (ifcRoute[2] === 'retry') {
          await ifcSuggestions(this.service).retry(current, projectId, ref); this.json(response, 204);
        } else if (ifcRoute[2] === 'dismiss') {
          ifcSuggestions(this.service).update(current, projectId, ref, { state: 'dismissed' });
          this.json(response, 204);
        } else if (ifcRoute[2] === 'accept') {
          if (!this.ifcWrites) fail(503, 'ifc_unavailable', 'capability', 'IFC writes are not enabled.');
          this.json(response, 200, await this.ifcWrites.accept(current, projectId, ref, input.objects as import('@aimo/contracts').IfcSuggestionV1['objects'], assertContract<string>('ProtocolId', input.clientRequestId)), 'CanvasDocumentActionReceipt');
        } else if (ifcRoute[2] === 'undo') {
          if (!this.ifcWrites) fail(503, 'ifc_unavailable', 'capability', 'IFC writes are not enabled.');
          this.json(response, 200, await this.ifcWrites.undo(current, projectId, ref, assertContract<string>('ProtocolId', input.clientRequestId)), 'CanvasDocumentActionReceipt');
        } else {
          const areaId = assertContract<string>('ProtocolId', input.areaId), record = readViewCapture(this.service.artifacts, current, projectId, ref);
          if (current.kind !== 'user') fail(403, 'user_required', 'auth', 'Sign in to request suggestions.');
          await ifcSuggestions(this.service).trigger({ actor: current, projectId, areaId, record, parentRefs: [ref], trigger: 'capture', force: true });
          this.json(response, 202, { suggestions: ifcSuggestions(this.service).list(current, projectId, areaId) });
        }
      }
      return;
    }
    const anchorRoute = /^\/api\/v1\/projects\/([^/]+)\/anchors$/.exec(url.pathname);
    if (request.method === 'POST' && anchorRoute) {
      fault.operationId = 'publishAnchor';
      const actor = this.actor(request, false), projectId = assertContract<string>('ProtocolId', decodeURIComponent(anchorRoute[1]!));
      fault.actorKind = actor.kind; fault.resourceId = projectId;
      this.service.project(actor, projectId);
      if (actor.kind !== 'user') fail(403, 'anchor_user_required', 'auth', '锚点确认需要用户会话');
      // Generated $defs/validator include this DTO; ProtocolRegistry's root properties omit its name.
      const input = assertContract<AnchorPublishRequest>('AnchorPublishRequest' as SchemaName, await this.body(request));
      // The body may arrive after a logout or membership change: re-establish the session and project access before the publication commits.
      const publisher = this.actor(request, false); this.service.project(publisher, projectId);
      if (publisher.kind !== 'user' || publisher.principalId !== actor.principalId) fail(403, 'anchor_user_required', 'auth', '锚点确认需要用户会话');
      // Check the envelope against the validated content, without discarding duplicate JSON keys.
      const artifactRef = this.service.publishAnchor(publisher, projectId, input);
      this.json(response, 200, artifactRef, 'ArtifactRef'); return;
    }
    const matched = routeRegistry.map(route => ({ route, match: new RegExp('^' + route.path.replace(/\{[^}]+\}/g, '([^/]+)') + '$').exec(url.pathname) })).find(value => value.match && value.route.method === request.method);
    if (!matched) { if (request.method === 'GET' && !url.pathname.startsWith('/api/') && !url.pathname.startsWith('/connector/')) { await this.staticFile(url.pathname, response); return; } fail(404, 'route_not_found', 'validation', 'API route does not exist.'); }
    const { route, match } = matched; const params: Record<string, string> = {};
    [...route.path.matchAll(/\{([^}]+)\}/g)].forEach((part, index) => { const name = part[1]!; const value = decodeURIComponent(match![index + 1]!); if (name !== 'ticket') assertContract('ProtocolId', value); params[name] = value; });
    fault.operationId = route.operationId;
    // `params.ticket` is a download bearer secret and is deliberately not recorded.
    if (params.id) fault.resourceId = params.id;
    fault.actorKind = route.auth === 'uploadTicket' ? 'uploadTicket' : 'anonymous';
    let actor: Actor | undefined;
    if (route.auth === 'session' || route.auth === 'sessionOrDevice') actor = this.actor(request, route.auth === 'sessionOrDevice');
    let conversationContext: import('@aimo/host-api').HostContext | undefined;
    if (actor) { fault.actorKind = actor.kind; conversationContext = this.authorizeConversationRoute(actor, route.operationId, route.path, params, request.method!); }
    if (['login', 'pairConnector', 'googleLoginStart', 'connectorLoginStart', 'connectorLoginExchange'].includes(route.operationId)) { this.origin(request); this.rateLimit(request); }
    let body: Record<string, unknown> = {};
    if (route.requestSchema && route.requestSchema !== 'binary') body = assertContract<Record<string, unknown>>(route.requestSchema as SchemaName, await this.body(request));
    await this.mutateConversationRoute(actor, route, params, request.method!, () =>
      this.dispatchRoute(request, response, url, route, params, actor, body, conversationContext));
  }
  private async mutateConversationRoute<T>(actor: Actor | undefined, route: typeof routeRegistry[number],
    params: Record<string, string>, method: string, work: () => Promise<T>): Promise<T> {
    if (!actor || ['GET', 'HEAD'].includes(method)
      || !/^\/api\/v1\/(conversations|runs|executions)\//.test(route.path)) return work();
    // The request body was awaited after the first check; check access and freezing again before the mutation runs.
    this.authorizeConversationRoute(actor, route.operationId, route.path, params, method);
    if (['updateWorkingSet', 'proposeWorkingSet', 'decideWorkingSet'].includes(route.operationId)) {
      const context = this.durable.authorize(actor, params.conversationId ?? params.id!, true);
      return sharedConversationGate(this.service.store).run(context, async () => {
        this.authorizeConversationRoute(actor, route.operationId, route.path, params, method);
        return work();
      });
    }
    return work();
  }
  private async dispatchRoute(request: IncomingMessage, response: ServerResponse, url: URL,
    route: typeof routeRegistry[number], params: Record<string, string>, actor: Actor | undefined, body: Record<string, unknown>, conversationContext?: import('@aimo/host-api').HostContext): Promise<void> {
    if (['listProjectFolders','createProjectFolderAuthorization','getProjectFolderAuthorization','cancelProjectFolderAuthorization','setProjectDefaultFolder','revokeProjectFolder'].includes(route.operationId)) {
      const service = projectFolders(this.service), projectId = params.id!;
      const output = route.operationId === 'listProjectFolders' ? await service.list(actor!, projectId)
        : route.operationId === 'createProjectFolderAuthorization' ? await service.create(actor!, projectId, body as unknown as import('@aimo/contracts').ProjectFolderAuthorizationCreate)
        : route.operationId === 'getProjectFolderAuthorization' ? await service.get(actor!, projectId, params.authorizationId!)
        : route.operationId === 'cancelProjectFolderAuthorization' ? await service.cancel(actor!, projectId, params.authorizationId!)
        : route.operationId === 'setProjectDefaultFolder' ? await service.setDefault(actor!, projectId, body as unknown as import('@aimo/contracts').ProjectFolderDefaultUpdate)
        : await service.revoke(actor!, projectId, params.workspaceId!, (body as unknown as import('@aimo/contracts').ProjectFolderRevoke).expectedRevision);
      this.json(response, route.successStatus, output, route.responseSchema as SchemaName); return;
    }
    if (route.operationId === 'saveDesignStoryboard') {
      const result = await saveDesignStoryboard(this.service, actor!, params.id!, body as unknown as import('@aimo/contracts').DesignStoryboardSave);
      this.json(response, route.successStatus, result, route.responseSchema as SchemaName); return;
    }
    if (['getAgentWorkspaces','listScopedMcpServers','localAgentAction','listLocalAgentJobs','callScopedMcp'].includes(route.operationId)) {
      const service=localAgents(this.service), resourceId=params.id!;
      const output=route.operationId==='getAgentWorkspaces' ? await service.inventory(actor!,resourceId,url.searchParams.get('deviceId')??'',url.searchParams.get('workspaceId')??undefined)
        :route.operationId==='listScopedMcpServers' ? await service.servers(actor!,resourceId,url.searchParams.get('deviceId')??undefined,url.searchParams.get('workspaceId')??undefined)
        :route.operationId==='localAgentAction' ? await service.action(actor!,resourceId,body as unknown as import('@aimo/contracts').LocalAgentAction)
        :route.operationId==='listLocalAgentJobs' ? service.list(actor!,resourceId)
        :await service.mcpCall(actor!,resourceId,body as unknown as import('@aimo/contracts').ScopedMcpCall);
      this.json(response,route.successStatus,output,route.responseSchema as SchemaName);return;
    }
    if (route.operationId === 'getDesignEvidence') {
      this.json(response, route.successStatus, readDesignEvidenceHttp(this.service, actor!, params.id!, url.searchParams.get('ref') ?? ''), route.responseSchema as SchemaName); return;
    }
    if (route.operationId === 'getDesignVerification' || route.operationId === 'getDesignStoryboard') {
      const directionId = url.searchParams.get('directionId') ?? undefined;
      const result = route.operationId === 'getDesignVerification'
        ? await readDesignVerificationHttp(this.service, actor!, params.id!, directionId)
        : await readDesignStoryboardHttp(this.service, actor!, params.id!, directionId);
      this.json(response, route.successStatus, result, route.responseSchema as SchemaName); return;
    }
    if (isDesignWorkflowOperation(route.operationId)) {
      if (!this.designWorkflows) fail(503, 'design_workflows_disabled', 'capability', 'Design workflow assets are not enabled on this service.');
      if (route.operationId === 'submitCanvasVisualAction') {
        const area = this.designWorkflows.areas.read(actor!, params.id!);
        const principalId = this.service.auth.session(actor!).principal.principalId;
        if (!this.service.store.get('canvas_visual_action', recordKey(area.areaId, principalId, String(body.clientRequestId)))) await this.prepareTaskDeviceInputs(actor!, area.projectId, body.intent as unknown as RunIntent);
      }
      const result = await this.designWorkflows.handle(route.operationId, actor!, params, body, url.searchParams);
      this.json(response, route.successStatus, result, route.responseSchema as SchemaName); return;
    }
    if (isProjectFilesOperation(route.operationId)) {
      const result = await this.projectFiles.handle(route.operationId, actor!, params, url.searchParams);
      if (result.kind === 'bytes') { response.writeHead(route.successStatus, result.headers); response.end(result.bytes); return; }
      this.json(response, route.successStatus, result.value, route.responseSchema as SchemaName); return;
    }
    const resourceId = params.id!;
    let output: unknown;
    switch (route.operationId) {
      case 'experienceCommand': {
        if (!this.service.learning) fail(503, 'memory_unavailable', 'capability', 'Experience learning is not enabled on this service.');
        try { output = { result: await this.service.learning.call(actor!, resourceId, String(body.method), body.args) ?? null }; }
        catch (error) {
          if (error instanceof CloudError) throw error;
          const code = typeof (error as { code?: unknown })?.code === 'string' && /^[a-z_]+$/.test((error as { code: string }).code) ? (error as { code: string }).code : 'memory_unavailable';
          if (code.includes('conflict')) fail(409, code, 'conflict', 'Experience changed; refresh before retrying.');
          if (code.includes('forbidden') || code === 'access_denied') fail(403, code, 'auth', 'Experience is not authorized.');
          if (code.includes('unavailable') || code.includes('not_configured')) fail(503, code, 'capability', 'Experience service is not ready.');
          fail(400, code, 'validation', 'Experience request could not be applied: ' + code);
        }
        break;
      }
      case 'listExperienceLibraries': case 'updateExperienceLibrary': case 'listExperienceEntries': case 'writeExperienceEntry': case 'getExperienceEntry': case 'changeExperienceEntry': {
        const libraries = this.service.experience;
        if (!libraries) fail(503, 'experience_unavailable', 'capability', 'Experience libraries are not enabled on this service.');
        if (route.operationId === 'listExperienceLibraries') output = libraries.libraries(actor!);
        else if (route.operationId === 'updateExperienceLibrary') output = libraries.setEnabled(actor!, resourceId, body.enabled === true);
        else if (route.operationId === 'listExperienceEntries') output = libraries.entries(actor!, resourceId, url.searchParams.get('query') ?? '', url.searchParams.get('state') ?? 'published');
        else if (route.operationId === 'writeExperienceEntry') output = libraries.writeManual(actor!, String(body.projectId), String(body.runId), typeof body.note === 'string' ? body.note : undefined);
        else if (route.operationId === 'getExperienceEntry') {
          const library = url.searchParams.get('library');
          if (!library) fail(400, 'parameter_invalid', 'validation', 'The library query parameter names the entry\'s library.');
          output = libraries.entry(actor!, library, resourceId);
        }
        else output = libraries.lifecycle(actor!, resourceId, body as unknown as import('@aimo/contracts').ExperienceEntryLifecycle);
        break;
      }
      case 'authProviders': output = { google: !!this.google && this.service.auth.accounts.some(account => !!account.google), password: this.service.auth.accounts.some(account => !!account.credentialHash) }; break;
      case 'googleLoginStart': {
        if (!this.google) fail(503, 'google_unconfigured', 'capability', 'Google sign-in is not available.');
        const started = this.google.start(String(body.returnTo));
        const secure = new URL(this.options.publicUrl).protocol === 'https:';
        response.setHeader('Set-Cookie', (secure ? '__Host-aimo_google_flow=' : 'aimo_google_flow=') + started.cookie + '; HttpOnly; SameSite=Lax; Path=/; Max-Age=600' + (secure ? '; Secure' : ''));
        output = { authorizationUrl: started.authorizationUrl }; break;
      }
      case 'googleLoginCallback': {
        response.setHeader('Cache-Control', 'no-store'); response.setHeader('Referrer-Policy', 'no-referrer');
        const secure = new URL(this.options.publicUrl).protocol === 'https:' ? '; Secure' : '';
        const cookieName = secure ? '__Host-aimo_google_flow' : 'aimo_google_flow';
        const cookies = [cookieName + '=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0' + secure];
        let location = '/?authError=google_state_invalid';
        try {
          if (!this.google || url.searchParams.getAll('state').length !== 1 || url.searchParams.getAll('code').length > 1 || url.searchParams.getAll('error').length > 1) throw new Error();
          const cookie = new RegExp('(?:^|;\\s*)' + cookieName + '=([^;]+)').exec(request.headers.cookie ?? '')?.[1] ?? '';
          const result = await this.google.callback(url.searchParams.get('state') ?? '', cookie, url.searchParams.get('code') ?? '', url.searchParams.has('error'));
          location = result.location;
          if (result.sessionId) cookies.push('aimo_session=' + result.sessionId + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800' + secure);
        } catch { /* State errors deliberately disclose no provider or account information. */ }
        response.writeHead(302, { Location: location, 'Set-Cookie': cookies }); response.end(); return;
      }
      case 'connectorLoginStart': output = this.deviceLogin.start(body as unknown as ConnectorLoginStart); break;
      case 'deviceAuthorization': output = this.deviceLogin.view(actor!, resourceId); break;
      case 'deviceAuthorizationDecision': output = this.deviceLogin.decide(actor!, resourceId, body as unknown as DeviceAuthorizationDecision); break;
      case 'connectorLoginExchange': output = this.deviceLogin.exchange(body as unknown as ConnectorLoginExchange); break;
      case 'login': {
        const result = this.service.auth.login(String(body.accountName), String(body.credential));
        const secure = new URL(this.options.publicUrl).protocol === 'https:' ? '; Secure' : '';
        response.setHeader('Set-Cookie', 'aimo_session=' + result.sessionId + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800' + secure); output = result.session; break;
      }
      case 'getAccountUsage': {
        if (actor?.kind !== 'user') fail(403, 'user_required', 'auth', 'Sign in to view account usage.');
        output = await this.accountUsage.read(actor.principalId); break;
      }
      case 'getSession': output = this.service.auth.session(actor!); break;
      case 'suggestAnchorScope': output = await this.service.suggestAnchorScope(actor!, resourceId, body as unknown as import('@aimo/contracts').AnchorScopeSuggestionRequest); break;
      case 'getWorkerModels': this.service.auth.session(actor!); output = this.options.durable?.workerModels?.() ?? this.service.workerModels(actor!); break;
      case 'controlWorker': {
        const record = this.service.services.getRun(actor!, resourceId);
        const context = this.durable.authorize(actor!, record.run.conversationId, true);
        if (actor!.kind !== 'user' || actor!.principalId !== record.principalId) fail(403, 'run_initiator_required', 'auth', 'Only the task initiator controls its workers.');
        if (body.action !== 'cancel' && body.action !== 'abandon') fail(409, 'worker_control_unsupported', 'capability', 'Durable workers support stop; corrections require a new package with exact inputRefs.');
        const port = this.options.durable?.workers;
        if (!port) fail(503, 'workers_unavailable', 'capability', 'Durable workers are not configured.');
        try { output = workerTaskList(await port.stop(context, body.taskIds as string[], resourceId), resourceId); }
        catch (error) { if (error instanceof Error && error.message === 'worker_task_not_owned') fail(403, 'worker_task_not_owned', 'auth', 'Worker does not belong to this task.'); throw error; }
        break;
      }
      case 'listKnowledge': this.service.project(actor!, resourceId); output = this.service.knowledge?.list(actor!, resourceId) ?? { enabled: false, sources: [], jobs: [] }; break;
      case 'listCanvasModelGenerations': case 'startCanvasModelGeneration': case 'dismissCanvasModelGeneration': case 'adviseCanvasModelGeneration': {
        // Canvas 11.8: direct 3D generation as the signed-in user; absent bridge or credential reads as unavailable.
        this.service.project(actor!, resourceId);
        if (actor!.kind !== 'user') fail(403, 'canvas_user_required', 'auth', 'A browser session is required.');
        const hybrid = this.service.hybrid;
        if (route.operationId === 'listCanvasModelGenerations') { output = hybrid ? hybrid.listCanvasGenerations(actor!.principalId, resourceId) : { available: false, jobs: [] }; break; }
        if (route.operationId === 'dismissCanvasModelGeneration') { if (!hybrid) fail(404, 'model_generation_not_found', 'validation', 'This 3D generation does not exist in the project.'); output = hybrid.dismissCanvasGeneration(actor!.principalId, resourceId, params.jobId!); break; }
        if (!hybrid?.canvasGenerationAvailable) fail(503, 'hybrid_generation_unavailable', 'capability', '3D generation is not configured on this service.');
        // The generation_options gate judges the card before the paid call (advice), and its outcome rides on the job (start).
        if (route.operationId === 'adviseCanvasModelGeneration') { output = await hybrid.adviseCanvasGeneration(actor!.principalId, resourceId, body as unknown as import('@aimo/contracts').CanvasModelGenerationAdviceRequest); break; }
        output = await hybrid.startCanvasGeneration(actor!.principalId, resourceId, body as unknown as import('@aimo/contracts').CanvasModelGenerationRequest); break;
      }
      case 'enqueueKnowledge': case 'searchKnowledge': case 'getKnowledgeJob': case 'removeKnowledge': {
        const knowledge = this.service.knowledge; if (!knowledge) fail(503, 'knowledge_unavailable', 'capability', 'Project knowledge is not configured.');
        if (route.operationId === 'enqueueKnowledge') output = knowledge.enqueue(actor!, resourceId, (body as unknown as import('@aimo/contracts').KnowledgeEnqueueRequest).sourceRef, String(body.clientRequestId));
        else if (route.operationId === 'searchKnowledge') output = await knowledge.search(actor!, resourceId, String(body.query), body.topK as number | undefined);
        else if (route.operationId === 'getKnowledgeJob') output = knowledge.job(actor!, resourceId);
        else await knowledge.remove(actor!, resourceId, params.sourceId!);
        break;
      }
      case 'logout': this.service.auth.logout(actor!); response.setHeader('Set-Cookie', 'aimo_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'); break;
      case 'createProject': output = this.service.createProject(actor!, String(body.name)); break;
      case 'listProjects': {
        const ids = actor!.kind === 'user' ? this.service.auth.principal(actor!.principalId).projectIds : [];
        output = { projects: ids.map(projectId => this.projectView(actor!, projectId)) }; break;
      }
      case 'getProject': output = this.projectView(actor!, resourceId); break;
      case 'updateProjectSettings': this.durable.settings.updateSettings(actor!, resourceId, body as unknown as import('@aimo/contracts').ProjectSettingsUpdate); output = this.projectView(actor!, resourceId); break;
      case 'updateProjectExtensionProfile': output = this.durable.settings.updateProfile(actor!, params.projectId!, body as unknown as import('@aimo/contracts').ExtensionProfileUpdate); break;
      case 'cutoverProjectRuntime': {
        this.durable.authorization.project(actor!, params.projectId!, true);
        if (body.dryRun !== true && !this.options.durable?.cutover) fail(503, 'runtime_cutover_unavailable', 'capability', 'Legacy cutover ports are not configured.');
        output = await this.runtimeCutover.run(actor!, params.projectId!, body as import('@aimo/contracts').RuntimeCutoverRequest); break;
      }
      case 'rollbackProjectRuntime': this.runtimeCutover.rollback(actor!, params.projectId!); output = this.projectView(actor!, params.projectId!); break;
      case 'updateConversationExtensions': output = await this.durable.configure(actor!, params.conversationId!, body as unknown as import('@aimo/contracts').ExtensionProfileUpdate); break;
      case 'refreshConversationSnapshot': {
        const context = this.durable.authorize(actor!, params.conversationId!, true);
        this.durable.durableId(params.conversationId!);
        if (!this.snapshotRefresh) fail(503, 'snapshot_unavailable', 'capability', 'Snapshot refresh is not configured.');
        output = await this.durable.exclusive(params.conversationId!, async () => {
          this.durable.authorize(actor!, params.conversationId!, true);
          const result = await handleSnapshotRefreshHttp({ refresh: this.snapshotRefresh! }, context, body);
          return unwrapHost(result.body);
        }); break;
      }
      case 'getAdvisoryReviews': case 'waiveAdvisoryReviews': {
        const context = this.durable.authorize(actor!, params.conversationId!, route.operationId === 'waiveAdvisoryReviews');
        const durableId = this.durable.durableId(params.conversationId!);
        if (!this.options.durable?.advisory) fail(503, 'advisory_unavailable', 'capability', 'Advisory review actions are unavailable.');
        output = await this.durable.exclusive(params.conversationId!, async () => {
          this.durable.authorize(actor!, params.conversationId!, route.operationId === 'waiveAdvisoryReviews');
          return this.options.durable!.advisory!(context, durableId, route.operationId === 'waiveAdvisoryReviews'
            ? body.waive as { obligationId: string; reason: string }[] : undefined);
        }); break;
      }
      case 'getConversationArtifact': {
        const context = this.durable.authorize(actor!, params.conversationId!);
        const artifact = this.service.artifacts.authorize(actor!, { artifactId: params.artifactId!, version: this.numeric(url.searchParams.get('version'), 1) });
        if (artifact.projectId !== context.projectId) fail(403, 'artifact_forbidden', 'auth', 'Artifact does not belong to this conversation project.');
        output = artifact; break;
      }
      case 'handoffConversation': output = await this.durable.branch(actor!, params.conversationId!, String(body.title), true); break;
      case 'forkDurableConversation': output = await this.durable.branch(actor!, params.conversationId!, String(body.title), false); break;
      case 'resetDurableConversation': await this.durable.reset(actor!, params.conversationId!, typeof body.handoff === 'string' ? body.handoff : undefined); break;
      case 'abortDurableConversation': await this.model.stop(actor!, params.conversationId!); break;
      case 'cancelExecution': {
        const execution = this.service.store.require<ExecutionRecord>('execution', params.executionId!);
        this.durable.authorize(actor!, execution.submit.conversationId, true);
        if (!this.runtimeStart?.cancelExecution) fail(503, 'execution_cancel_unavailable', 'capability', 'Execution cancellation is not configured.');
        output = await this.durable.exclusive(execution.submit.conversationId, async () => {
          const context = this.durable.authorize(actor!, execution.submit.conversationId, true);
          return this.runtimeStart!.cancelExecution!(context, params.executionId!);
        }); break;
      }
      case 'listConversations': this.service.project(actor!, resourceId); output = { conversations: this.service.store.all<ConversationRecord>('conversation').filter(c => c.summary.projectId === resourceId && !this.service.store.get('canvas_background_conversation', c.summary.conversationId)).flatMap(c => {
        try { const metadata = this.durable.metadata.read(c.summary.conversationId); return [{ ...c.summary, runtime: metadata.runtime, frozen: metadata.frozen }]; }
        catch (error) { if (error instanceof CloudError && error.error.code === 'conversation_not_found') return []; throw error; }
      }) }; break;
      case 'createConversation': output = await this.durable.create(actor!, resourceId, body as unknown as CreateConversationRequest); break;
      case 'createBoard': output = this.service.createBoard(actor!, resourceId, String(body.name)); break;
      case 'getBoard': output = this.service.board(actor!, resourceId); break;
      case 'patchBoard': {
        const board = this.service.patchBoard(actor!, resourceId, body as unknown as BoardPatch); output = board;
        for (const area of this.service.store.all<import('@aimo/contracts').CanvasTaskArea>('canvas_task_area').filter(area => area.boardId === board.boardId)) ifcSuggestions(this.service).annotations(actor!, board.projectId, area.areaId, board.annotations);
        break;
      }
      case 'getConversationWorkerTasks': {
        const port = this.options.durable?.workers;
        if (!port) fail(503, 'workers_unavailable', 'capability', 'Durable workers are not configured.');
        const view = await port.read(conversationContext!);
        this.durable.authorization.conversation(actor!, resourceId);
        output = { tasks: view.tasks.map(task => ({ id: task.id, kind: task.kind, ...(task.runId === undefined ? {} : { runId: task.runId }), ...(task.purpose === undefined ? {} : { purpose: task.purpose }),
          ...(task.owner === undefined ? {} : { owner: task.owner }), abortRequested: task.abortRequested, state: { status: task.state.status, ...('phase' in task.state ? { phase: task.state.phase } : {}) } })),
          results: Object.fromEntries(Object.entries(view.results).map(([id, result]) => [id, Object.fromEntries(Object.entries({ runId: result.runId, supervisorId: result.supervisorId,
            purpose: result.purpose, state: result.state, reason: result.reason }).filter(([, value]) => value !== undefined))])) };
        break;
      }
      case 'getConversation': output = await this.durable.read(actor!, resourceId); break;
      case 'getWorkingSet': output = this.service.getWorkingSet(actor!, resourceId); break;
      case 'updateWorkingSet': output = this.durable.updateWorkingSet(actor!, resourceId, assertContract('WorkingSetUpdate', body)); break;
      case 'proposeWorkingSet': output = this.service.proposeWorkingSet(actor!, resourceId, assertContract('WorkingSetProposalRequest', body)); break;
      case 'decideWorkingSet': output = this.service.decideWorkingSet(actor!, resourceId, assertContract('WorkingSetDecision', body)); break;
      case 'submitRun': {
        const intent = body as unknown as RunIntent;
        if (!this.model.isDurable(resourceId)) {
          const conversation = this.service.conversationRecord(actor!, resourceId);
          if (!this.service.store.get('request', conversation.summary.projectId + ':' + resourceId + ':' + intent.clientRequestId)) await this.prepareTaskDeviceInputs(actor!, conversation.summary.projectId, intent);
        }
        output = await this.model.submit(actor!, resourceId, intent); break;
      }
      case 'getRun': output = this.service.services.runView(actor!, resourceId); break;
      case 'getRunDiagnostics': {
        const record = this.service.services.getRun(actor!, resourceId);
        output = { runId: resourceId, metrics: { ...record.metrics, taskTrace: summarizeTaskTrace(record.metrics) }, requestCoverage: requestCoverage(record.metrics), workers: workerPolicyDiagnostics(this.service.store, resourceId) };
        break;
      }
      case 'getRunContinuationFacts': output = this.service.continuationFactPage(actor!, resourceId, url.searchParams.has('offset') ? this.numeric(url.searchParams.get('offset'), 0) : 0); break;
      case 'getExecutionResult': output = this.service.services.getExecutionResult(actor!, resourceId); break;
      case 'cancelRun': output = await this.model.cancel(actor!, resourceId, String(body.clientRequestId)); break;
      case 'answerInput': output = await this.model.answer(actor!, resourceId, body as unknown as InputResponseRequest); break;
      case 'decideTaskAction': output = await this.model.decideTaskAction(actor!, resourceId, params.actionId!, body as unknown as import('@aimo/contracts').TaskActionDecision); break;
      case 'executeNoticeAction': output = this.service.noticeAction(actor!, resourceId, params.executionId!, body as unknown as import('@aimo/contracts').ExecutionNoticeActionRequest); break;
      case 'resumeRun': output = await this.model.resume(actor!, resourceId, body as unknown as ResumeRequest); break;
      case 'resolveTargetRecovery': output = await this.service.resolveTargetRecovery(actor!, resourceId, body as unknown as TargetRecoveryRequest,
        () => this.authorizeConversationRoute(actor!, route.operationId, url.pathname, params, request.method!)); break;
      case 'reconcileRun': output = this.service.visibleRun(actor!, await this.service.reconcileRun(actor!, resourceId,
        body as unknown as import('@aimo/contracts').ReconcileRunRequest,
        () => this.authorizeConversationRoute(actor!, route.operationId, url.pathname, params, request.method!))); break;
      case 'closeTracking': output = this.service.closeTracking(actor!, resourceId, body as unknown as CloseTrackingRequest); break;
      case 'closeTransfer': output = this.service.closeTransfer(actor!, resourceId, body as unknown as CloseTransferRequest); break;
      case 'conversationEvents': await this.events(request, response, actor!, resourceId, this.numeric(url.searchParams.get('after') ?? '0', 0)); return;
      case 'listDevices': {
        const projectId = url.searchParams.has('projectId') ? assertContract<string>('ProtocolId', url.searchParams.get('projectId')) : undefined;
        const principal = this.service.auth.session(actor!).principal;
        if (projectId) this.service.project(actor!, projectId);
        output = { devices: this.service.devices.list(principal.principalId, projectId) }; break;
      }
      case 'listTargets': case 'getCapabilities': {
        const projectId = url.searchParams.has('projectId') ? assertContract<string>('ProtocolId', url.searchParams.get('projectId')) : undefined;
        if (projectId) this.service.project(actor!, projectId);
        const device = this.service.auth.useDevice(this.service.auth.session(actor!).principal.principalId, resourceId, projectId);
        let discovery = this.service.devices.observed(resourceId);
        if (device.connectionState === 'online') { try { discovery = await this.service.devices.discover(resourceId); } catch {} }
        const { executableProfile: _executorProfile, ...capabilities } = discovery.capabilities;
        output = route.operationId === 'listTargets' ? discovery.targets : capabilities; break;
      }
      case 'createPairing': output = this.service.devices.pairing(this.service.auth.session(actor!).principal.principalId, String(body.displayName)); break;
      case 'revokeDevice': {
        this.service.auth.ownDevice(this.service.auth.session(actor!).principal.principalId, params.deviceId!);
        this.service.devices.revoke(params.deviceId!); break;
      }
      case 'reauthorizeDevice': output = this.service.devices.reauthorize(this.service.auth.session(actor!).principal.principalId, params.deviceId!); break;
      case 'pairConnector': output = this.service.devices.pair(body as unknown as ConnectorPairRequest); break;
      case 'createUpload': output = this.service.artifacts.create(actor!, resourceId, body as unknown as UploadRequest); break;
      case 'getUploadIntent': output = this.service.artifacts.intent(actor!, resourceId, params.intentId!); break;
      case 'getLocalTransferEndpoint': output = this.localTransfers.endpoint(actor!, resourceId, assertContract<string>('ProtocolId', url.searchParams.get('deviceId'))); break;
      case 'createLocalTransfer': output = await this.localTransfers.create(actor!, resourceId, body as unknown as import('@aimo/contracts').LocalTransferRequest); break;
      case 'prepareDeviceInputs': output = await this.localTransfers.prepare(actor!, resourceId, body as unknown as import('@aimo/contracts').DeviceInputPrepare); break;
      case 'getLocalTransfer': output = this.localTransfers.status(actor!, resourceId); break;
      case 'verifyLocalTransferProof': output = await this.localTransfers.proof(actor!, resourceId, body as unknown as import('@aimo/contracts').LocalTransferProof); break;
      case 'registerLocalTransfer': output = this.localTransfers.register(actor!, resourceId, (body as unknown as import('@aimo/contracts').LocalTransferRegister).fileRef); break;
      case 'putUpload': output = await this.service.artifacts.receive(resourceId, request.headers.authorization?.replace(/^Bearer /, '') ?? '', request); break;
      case 'completeUpload': output = this.service.artifacts.complete(actor!, resourceId, body as unknown as UploadCompleteRequest); break;
      case 'listArtifacts': this.service.project(actor!, resourceId); output = { artifacts: this.service.artifacts.list(resourceId) }; break;
      case 'getArtifact': output = this.service.artifacts.authorize(actor!, { artifactId: resourceId, version: this.numeric(url.searchParams.get('version'), 1) }); break;
      case 'createDownloadTicket': output = this.service.artifacts.ticket(actor!, { artifactId: resourceId, version: Number(body.version) }, body.purpose as 'preview' | 'download' | 'execution_input'); break;
      case 'downloadContent': await this.service.artifacts.download(params.ticket!, response, request.headers['if-none-match']); return;
      default: fail(500, 'route_unimplemented', 'capability', 'Published route has no implementation.');
    }
    this.json(response, route.successStatus, output, route.responseSchema ? route.responseSchema as SchemaName : undefined);
  }
  private authorizeConversationRoute(actor: Actor, operation: string, path: string, params: Record<string, string>, method: string): import('@aimo/host-api').HostContext | undefined {
    let conversationId: string | undefined;
    if (path.startsWith('/api/v1/conversations/')) conversationId = params.conversationId ?? params.id;
    else if (path.startsWith('/api/v1/runs/')) {
      const run = this.service.store.get<RunRecord>('run', params.id!);
      if (operation === 'getRunDiagnostics' && run?.run.phase === 'terminal' && !run.run.conversationId) {
        this.durable.authorization.project(actor, run.projectId); return;
      }
      conversationId = run?.run.conversationId;
    }
    else if (path.startsWith('/api/v1/executions/')) conversationId = this.service.store.get<ExecutionRecord>('execution', params.executionId ?? params.id!)?.submit.conversationId;
    else return;
    if (!conversationId) fail(403, 'conversation_forbidden', 'auth', 'Conversation access is not granted.');
    const mutate = !['GET', 'HEAD'].includes(method) && operation !== 'handoffConversation';
    const context = this.durable.authorize(actor, conversationId, mutate, operation === 'updateConversationExtensions');
    if (['executeNoticeAction', 'resolveTargetRecovery', 'reconcileRun', 'closeTracking', 'closeTransfer',
        'proposeWorkingSet', 'decideWorkingSet'].includes(operation)) {
      this.model.requireLegacy(actor, conversationId);
    }
    return context;
  }
  private async prepareTaskDeviceInputs(actor: Actor, projectId: string, intent: RunIntent): Promise<void> {
    if (!intent.inputDeviceFileRefs?.length) return;
    const deviceId = intent.selectedTarget?.deviceId ?? intent.inputDeviceFileRefs[0]!.deviceId;
    const lease = await this.localTransfers.prepare(actor, projectId, { clientRequestId: intent.clientRequestId, deviceId, fileRefs: [intent.inputDeviceFileRefs[0]!, ...intent.inputDeviceFileRefs.slice(1)] });
    if (lease.leaseId !== intent.deviceInputLeaseId) fail(409, 'device_input_unprepared', 'conflict', 'Device input preparation expired or changed. Refresh the explicit preparation before submitting again.');
  }
  private async events(request: IncomingMessage, response: ServerResponse, actor: Actor, conversationId: string, after: number): Promise<void> {
    this.service.conversationRecord(actor, conversationId);
    let replay: ProductEvent[];
    try { replay = this.service.store.replay(conversationId, after); }
    catch (error) { if (error instanceof CloudError && error.error.code === 'resync_required') { this.json(response, 409, { error: error.error, snapshot: await this.durable.read(actor, conversationId) }, 'ResyncRequired'); return; } throw error; }
    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no', 'X-Content-Type-Options': 'nosniff' });
    response.flushHeaders();
    // A settlement emits a payload-less wake on the same channel; only product events are streamed.
    const send = (event: ProductEvent | undefined) => {
      if (!event) return;
      try { this.durable.authorize(actor, conversationId); } catch { response.end(); return; }
      if (response.writableLength > 1_048_576) { response.destroy(); return; }
      response.write('id: ' + event.sequence + '\nevent: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n');
    };
    for (const event of replay) send(event);
    this.service.store.events.on(conversationId, send);
    const timer = setInterval(() => {
      try { this.service.auth.session(actor); this.service.auth.authorize(actor, this.service.conversationRecord(actor, conversationId).summary.projectId); response.write(': heartbeat\n\n'); } catch { response.end(); }
    }, 15_000); timer.unref();
    response.on('close', () => { clearInterval(timer); this.service.store.events.off(conversationId, send); });
  }
  private async staticFile(pathname: string, response: ServerResponse): Promise<void> {
    if (!this.options.webRoot) fail(404, 'web_unconfigured', 'validation', 'Web application root is not configured.');
    const root = realpathSync(this.options.webRoot); const requested = join(root, decodeURIComponent(pathname));
    const candidate = existsSync(requested) && statSync(requested).isFile() ? requested : join(root, 'index.html');
    if (!existsSync(candidate)) fail(404, 'web_missing', 'storage', 'Web build is missing.');
    const absolute = realpathSync(candidate); const rel = relative(root, absolute);
    if (isAbsolute(rel) || rel.startsWith('..')) fail(403, 'path_forbidden', 'auth', 'Static path escapes web root.');
    const media: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
    const decoderPolicy = pathname === '/model-decoders/meshopt-worker.js' ? " 'wasm-unsafe-eval'" : '';
    const localPolicy = this.options.localFileTransfer === true ? ' http://127.0.0.1:*' : '';
    response.writeHead(200, { 'Content-Type': media[extname(absolute)] ?? 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'Content-Security-Policy': `default-src 'self'; script-src 'self'${decoderPolicy}; worker-src 'self' blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' blob: data:; connect-src 'self'${localPolicy}; object-src 'self' blob:; frame-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'` });
    await pipeline(createReadStream(absolute), response);
  }
  listen(port = 3000, host = '127.0.0.1'): Promise<void> { return new Promise((resolve, reject) => { this.server.once('error', reject); this.server.listen(port, host, () => { this.server.off('error', reject); resolve(); }); }); }
  /** Synchronous admission fence, including upgraded Connector sockets. */
  stopAdmission(): void {
    if (this.admissionClosed) return;
    this.admissionClosed = true;
    this.stopped = new Promise<void>(resolve => this.server.close(() => resolve()));
    this.server.closeAllConnections();
    this.service.devices.close();
  }
  async close(): Promise<void> {
    closeProjectFolders(this.service);
    this.stopAdmission();
    if (this.deviceInputCleanup) clearInterval(this.deviceInputCleanup);
    try { await this.accountUsage.close(); }
    finally {
      try { await this.options.durable?.close?.(); }
      finally { await this.service.close(); }
    }
    await this.stopped;
  }
}
