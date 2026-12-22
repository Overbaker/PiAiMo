// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { observeHostProcess, type HostProcessObservation } from './host-process.js';
import { managedOutputError, managedOutputPolicy, writesManagedOutput } from './managed-output-policy.js';
import { assertContract, assertSchema, parseJson, canonicalJson } from '@aimo/contracts/executor';
import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import { stat } from 'node:fs/promises';
import type { ExecutionSubmit, OperationCapability, CapabilityCatalog, DiscoveryResult, DiscoveryRequest, TargetAddress, TargetList, CodeCall, OperationCall, DeviceFileRead, DeviceFileInfo } from '@aimo/contracts/executor';
import { RouterClient, RouterError, operationRun, codeRun, sequenceRequest, sequenceStep, composeRequest, field, MAX_FRAME_BYTES } from './generated/router-client.js';
import { array, object, text, safeText, isUuid } from './reports.js';
import { discoverGhComponents } from './gh-component-discovery.js';
import { ConnectorFailure, atStage } from './errors.js';
import type { FailureStage } from './errors.js';
import type { ArtifactPort } from './artifacts.js';
import { contentHash } from './artifacts.js';
import type { PreparedRequest, DispatchResponse, RouterObservation } from './journal.js';
import { matchingFilePolicies, unsupportedFileOperation } from './file-policy.js';
import { documentRelationships } from './document-relationships.js';
import { DocumentPathLedger, savedDocumentPath } from './document-paths.js';
import { capabilityProfile, type ProfileContext } from './capability-profile.js';
import { observeRuntimeEnvironment } from './runtime-environment.js';
import { CODE_PACKAGE_LANE, prepareSupportFiles, routerSupportsCodePackages } from './code-package.js';
import { DeviceFileDispatchRefusal, type DeviceFilePort } from './local-files.js';
import { readDeviceFile } from './device-file-reads.js';

export interface RouterPort {
  readonly validatedControlVersion?: number;
  status(): Promise<Record<string, unknown>>;
  listInstances(): Promise<Record<string, unknown>[]>;
  describeLane?(hostInstanceId: string, lane: string): Promise<Record<string, unknown>>;
  describeCapabilities(): Promise<Record<string, unknown>>;
  execute(request: Record<string, unknown>): Promise<Record<string, unknown>>;
  sequence(request: Record<string, unknown>): Promise<Record<string, unknown>>;
  compose(request: Record<string, unknown>): Promise<Record<string, unknown>>;
  getRun(runId: string): Promise<Record<string, unknown>>;
  cancelRun(runId: string): Promise<string>;
  call?(frame: Record<string, unknown>): Promise<Record<string, unknown>>;
}
export function windowsRouter(): RouterPort {
  if (process.platform !== 'win32') throw new ConnectorFailure('windows_required', 'The real Router adapter requires Windows under the Router owner account.');
  return new RouterClient();
}

export async function observeRouter(router: Pick<RouterPort, 'status'>): Promise<RouterObservation> {
  const status = await router.status();
  const startedUtc = field(status, 'startedUtc');
  // Preserve all .NET timestamp precision: Date round-tripping would lose process identity.
  return { startedUtc: typeof startedUtc === 'string' && Number.isFinite(Date.parse(startedUtc)) ? startedUtc : null, observedAt: new Date().toISOString() };
}

const metadataOf = (target: TargetAddress) => target.kind === 'host_handle' ? target.metadata : target.kind === 'host_selector' ? target : null;
const scopes = ['Host', 'RhinoDocument', 'GhDocument', 'GhComponent'];

function catalogOperations(raw: Record<string, unknown>, source: 'router' | 'host'): OperationCapability[] {
  return array(field(raw, 'operations')).flatMap(entry => {
    const name = text(field(entry, 'name'));
    const version = text(field(entry, 'version'));
    const scope = text(field(entry, 'scope'));
    const declaredTarget = text(field(entry, 'targetKind'));
    if (declaredTarget && !['Rhino', 'Grasshopper', 'Any'].includes(declaredTarget)) throw new ConnectorFailure('invalid_capability_catalog', 'Observed operation has an unsupported target kind.', 'capability');
    if (!scopes.includes(scope)) throw new ConnectorFailure('invalid_capability_catalog', 'Observed operation has an unsupported scope.', 'capability');
    if (unsupportedFileOperation(source, name, version, scope)) return [];
    const parameterText = field(entry, 'parameterSchema');
    const parameterSchema = typeof parameterText === 'string' ? parseJson<Record<string, unknown>>(parameterText) : object(parameterText);
    const resultText = field(entry, 'resultSchema');
    const resultSchema = typeof resultText === 'string' && resultText ? parseJson<Record<string, unknown>>(resultText) : undefined;
    const properties = object(parameterSchema.properties);
    const policies = matchingFilePolicies(source, name, version, scope);
    if (policies.some(policy => object(properties[policy.pointer.slice(1)]).type !== 'string')) return [];
    const fileParameterPointers = policies.map(policy => policy.pointer);
    const outputPolicy = managedOutputPolicy(source, name, version, scope);
    const managedSave = !!outputPolicy && outputPolicy.path !== 'none';
    if (managedSave && object(properties.Path).type !== 'string') return [];
    const bindingDescription = policies.map(policy => policy.devicePathOnly
      ? `File input ${policy.pointer} requires a device path this device reported as a saved document (deviceFileInputs); artifacts and literal paths are refused.`
      : `File input ${policy.pointer} requires an immutable artifact binding${policy.required ? '.' : ' when nonempty; an empty default remains allowed.'}`).join(' ');
    const sequenceDescription = source === 'router' || scope === 'Host'
      ? 'Current Connector does not admit this operation in a v3 sequence.'
      : scope.startsWith('Gh') ? 'GH sequences must contain document operations only or component code only; mixed scopes are refused before dispatch.' : 'Rhino v3 sequences require document scope for every step.';
    const rawMutability = field(entry, 'mutability');
    const mutability = rawMutability === 'ReadOnly' || rawMutability === 0 ? 'read_only'
      : rawMutability === 'Mutating' || rawMutability === 1 ? 'mutating' : 'unknown';
    return [assertContract<OperationCapability>('OperationCapability', {
      name, version, source, scope, targetKind: source === 'router' ? 'Any' : declaredTarget || (scope === 'Host' ? 'Any' : scope.startsWith('Gh') ? 'Grasshopper' : 'Rhino'),
      mutability,
      parameterSchema, ...(resultSchema ? { resultSchema } : {}), fileParameterPointers, description: [bindingDescription, sequenceDescription, managedSave ? (outputPolicy!.path === 'optional' ? 'Omit Path to save in place. For a save-as use ' : 'Use ') + 'a single operation with Path=aimo-managed-output and managedOutput.name ending .3dm for Rhino or .gh for GH. Connector allocates a new output file; arbitrary paths and overwrite are forbidden.' : ''].filter(Boolean).join(' '),
    })];
  });
}

/** Router status feature marker: Operation runs and sequence steps accept the envelope field keepInputs. */
export const ROUTER_KEEP_INPUTS_FEATURE = 'OperationKeepInputs';
export function routerSupportsKeepInputs(status: Record<string, unknown>): boolean {
  const features = field(status, 'features');
  return Array.isArray(features) && features.includes(ROUTER_KEEP_INPUTS_FEATURE);
}

export type FileStat = (path: string) => Promise<{ size: number; mtime: Date }>;

/** Metadata of a path its own host just reported as a saved document (document-lineage); never reads contents. */
export const FILE_INFO_TIMEOUT_MS = 2000;
export async function documentFileInfo(path: string, statFile: FileStat = stat, timeoutMs = FILE_INFO_TIMEOUT_MS): Promise<DeviceFileInfo> {
  let timer: NodeJS.Timeout | undefined;
  try {
    // A slow share must not hold discovery past its deadline; the document stays discoverable without metadata.
    const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('file metadata timed out')), timeoutMs); });
    const { size, mtime } = await Promise.race([statFile(path), timeout]);
    return { size, mtime: mtime.toISOString() };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    return { unavailable: code === 'ENOENT' || code === 'ENOTDIR' ? 'not_found' : code === 'EACCES' || code === 'EPERM' ? 'access_denied' : 'error' };
  } finally { clearTimeout(timer); }
}

export class RouterAdapter {
  private readonly frozenDeviceInputs = new WeakMap<PreparedRequest, ExecutionSubmit>();
  // Per-observation evidence stays off the wire and cannot be mixed across concurrent prepares.
  private readonly processObservations = new WeakMap<DiscoveryResult, HostProcessObservation>();
  constructor(readonly deviceId: string, readonly router: RouterPort, readonly artifacts: ArtifactPort, readonly documentPaths = new DocumentPathLedger(), readonly statFile: FileStat = stat, readonly localFiles?: DeviceFilePort) {}
  pinInputs(submit: ExecutionSubmit): void {
    if (submit.deviceFileBindings?.length && !this.localFiles) throw new ConnectorFailure('connector_capability_unsupported', 'This Connector has no registered device input reader.', 'capability');
    this.localFiles?.pinInputs(submit);
  }
  releaseInputs(executionId: string): void { this.localFiles?.releaseInputs(executionId); }
  private readonly probeAdvertisements = new Map<string, Record<string, unknown>>();
  async discover(request: DiscoveryRequest, profileContext?: ProfileContext): Promise<DiscoveryResult> {
    const discoveryStarted = performance.now();
    if (request.target && request.target.deviceId !== this.deviceId) throw new ConnectorFailure('device_mismatch', 'Discovery target belongs to another device.', 'auth');
    const now = new Date().toISOString();
    const targets: TargetList = { deviceId: this.deviceId, observedAt: now, completeness: 'unknown', targets: [] };
    const catalog: CapabilityCatalog = { deviceId: this.deviceId, catalogHash: contentHash('unknown'), observedAt: now, completeness: 'unknown', routerStatus: 'Unknown', hostStatus: 'Unknown', operations: [], codeLanes: [], supportsHostContinuation: false };
    const catalogLaneFingerprints: { name: string; catalogHash: string }[] = [];
    let instances: Record<string, unknown>[] = [];
    let instancesObserved = false;
    let filteredByConnector = false;
    let routerStatus: Record<string, unknown> = {};
    try {
      routerStatus = await this.router.status();
      catalog.routerStatus = 'Ready';
      targets.targets.push({ target: { kind: 'router_local', deviceId: this.deviceId }, observation: { state: 'unknown', observedAt: now }, availability: 'Ready', displayName: 'Local Router' });
      instances = await this.router.listInstances();
      targets.relationships = documentRelationships(instances, now);
      instancesObserved = true;
      targets.completeness = 'complete';
      const savedPaths: string[] = [];
      const fileInfos: Promise<void>[] = [];
      for (const instance of instances) {
        const hostInstanceId = field(instance, 'hostInstanceId');
        const targetKind = text(field(instance, 'kind'));
        if (!isUuid(hostInstanceId) || !['Rhino', 'Grasshopper'].includes(targetKind)) { targets.completeness = 'partial'; continue; }
        const availability = field(instance, 'state') === 'Ready' ? 'Ready' : 'Unknown';
        targets.targets.push({ target: assertContract<TargetAddress>('TargetAddress', { kind: 'host_selector', deviceId: this.deviceId, hostInstanceId, targetKind, scope: 'Host' }), availability, displayName: targetKind + ' host', observation: { state: 'unknown', observedAt: now } });
        for (const document of array(field(instance, 'documents'))) {
          const documentId = field(document, 'documentId');
          if (!isUuid(documentId)) { targets.completeness = 'partial'; continue; }
          const solver = text(field(document, 'solverState'));
          const state = solver === 'Solving' ? 'busy' : solver === 'Idle' || solver === 'NeverSolved' ? 'available' : 'unknown';
          const displayName = safeText(field(document, 'displayName'), 256) || targetKind + ' document';
          // The host reports 0 when it does not track a discovery-time generation at all.
          // Forwarding that as `targetGeneration: 0` would be indistinguishable from a real
          // generation, so an unreported one is simply absent and the caller keeps using the
          // existing reject-then-retry path.
          const reported = field(document, 'targetGeneration');
          const targetGeneration = Number.isSafeInteger(reported) && Number(reported) > 0 ? { targetGeneration: Number(reported) } : {};
          // Saved documents only (design-workflow 8.4 path source option 1); older hosts omit the field.
          const filePath = savedDocumentPath(field(document, 'filePath'));
          if (filePath) savedPaths.push(filePath);
          // document-lineage: the host's unsaved flag, and stat-only metadata of the path it reported.
          const modified = field(document, 'modified');
          const entry: TargetList['targets'][number] = { target: assertContract<TargetAddress>('TargetAddress', { kind: 'host_selector', deviceId: this.deviceId, hostInstanceId, targetKind, scope: targetKind === 'Rhino' ? 'RhinoDocument' : 'GhDocument', documentId, ...targetGeneration }), availability, displayName, observation: { state, observedAt: now }, ...(filePath ? { filePath } : {}), ...(typeof modified === 'boolean' ? { modified } : {}) };
          targets.targets.push(entry);
          if (filePath) fileInfos.push(documentFileInfo(filePath, this.statFile).then(fileInfo => { entry.fileInfo = fileInfo; }));
        }
      }
      await Promise.all(fileInfos);
      this.documentPaths.observe(savedPaths);
    } catch { targets.completeness = targets.targets.length ? 'partial' : 'unknown'; }
    if (request.includeCapabilities) {
      try {
        const raw = await this.router.describeCapabilities(); const operations = catalogOperations(raw, 'router');
        filteredByConnector ||= operations.length !== array(field(raw, 'operations')).length;
        catalog.operations.push(...operations); catalog.routerStatus = 'Ready'; catalog.completeness = 'partial';
      }
      catch { catalog.routerStatus = 'Unknown'; }
      const selected = request.target ? metadataOf(request.target) : null;
      if (selected && instancesObserved) {
        const selectedInstance = instances.find(instance => field(instance, 'hostInstanceId') === selected.hostInstanceId && field(instance, 'kind') === selected.targetKind);
        const lane = array(field(selectedInstance, 'lanes')).find(candidate => field(candidate, 'name') === 'AiMo.' + selected.targetKind);
        const state = text(field(lane, 'state'));
        catalog.hostStatus = state === 'Ready' || state === 'NotAdvertised' ? state : 'Unknown';
        if (catalog.hostStatus === 'Ready') {
          const lanes: CapabilityCatalog['codeLanes'] = [selected.targetKind === 'Rhino' ? 'CSharpCode' : 'GhCode'];
          // Multi-file packages only when this Router reports it compiles SupportFiles.
          if (selected.targetKind === 'Rhino' && routerSupportsCodePackages(routerStatus)) lanes.push(CODE_PACKAGE_LANE);
          catalog.codeLanes = lanes;
        }
        // Older Routers expose the catalog only through the Rhino-document compatibility operation.
        const rhino = instances.find(instance => field(instance, 'hostInstanceId') === selected.hostInstanceId && field(instance, 'kind') === 'Rhino' && field(instance, 'state') === 'Ready');
        const document = array(field(rhino, 'documents')).find(candidate => isUuid(field(candidate, 'documentId')));
        if (this.router.describeLane || (rhino && document)) {
          try {
            let raw: Record<string, unknown> | undefined;
            if (this.router.describeLane) {
              try { raw = await this.router.describeLane(selected.hostInstanceId, 'AiMo.' + selected.targetKind); }
              catch (error) {
                if (!(error instanceof RouterError) || !['UnknownRequest', 'HostVersionUnsupported'].includes(error.code)) throw error;
              }
            }
            if (!raw) {
              if (!rhino || !document) throw new Error('Legacy discovery requires a Rhino document');
              const report = await this.router.execute(operationRun('describe_capabilities', '1.0.0', {
                hostInstanceId: selected.hostInstanceId, targetKind: 'Rhino', scope: 'RhinoDocument', documentId: text(field(document, 'documentId')),
                agentId: 'aimo-connector-discovery', conversationId: 'aimo-connector-discovery', timeoutSeconds: 30,
              }));
              if (field(report, 'success') !== true) throw new Error('Discovery failed');
              raw = object(field(report, 'payload'));
            }
            if (profileContext) {
              const fingerprint = text(field(raw, 'catalogHash'));
              if (fingerprint) catalogLaneFingerprints.push({ name: 'AiMo.' + selected.targetKind, catalogHash: fingerprint });
            }
            const observed = catalogOperations(raw, 'host');
            const environmentVersion = ['1.1.0', '1.0.0'].find(version => observed.some(operation => operation.name === 'observe_runtime_environment' && operation.version === version && operation.targetKind === 'Rhino' && operation.scope === 'RhinoDocument' && operation.mutability === 'read_only'));
            if (!profileContext && document && environmentVersion) {
              const environment = await observeRuntimeEnvironment(this.router, selected.hostInstanceId, text(field(document, 'documentId')), 10000 - (performance.now() - discoveryStarted), environmentVersion);
              if (environment) catalog.runtimeEnvironments = [environment];
            }
            filteredByConnector ||= observed.length !== array(field(raw, 'operations')).length;
            catalog.operations.push(...observed.filter(operation => operation.targetKind === 'Any' || operation.targetKind === selected.targetKind));
            catalog.completeness = catalog.routerStatus === 'Ready' && catalog.hostStatus === 'Ready' ? 'complete' : 'partial';
          } catch { catalog.completeness = 'partial'; }
        }
      } else if (request.target?.kind === 'router_local') catalog.completeness = catalog.routerStatus === 'Ready' ? 'complete' : 'unknown';
      if (profileContext && !request.target && catalog.routerStatus === 'Ready') catalog.completeness = 'complete';
      if (!profileContext && filteredByConnector && catalog.completeness === 'complete') catalog.completeness = 'partial';
      catalog.catalogHash = contentHash(canonicalJson({ operations: catalog.operations, codeLanes: catalog.codeLanes, hostStatus: catalog.hostStatus, routerStatus: catalog.routerStatus }));
    }
    const selectedMetadata = request.target ? metadataOf(request.target) : null;
    if (request.includeTargets && selectedMetadata?.targetKind === 'Grasshopper' && (selectedMetadata.scope === 'GhDocument' || selectedMetadata.scope === 'GhComponent')) {
      const document = targets.targets.find(entry => entry.availability === 'Ready' && entry.target.kind === 'host_selector' && entry.target.scope === 'GhDocument' && entry.target.hostInstanceId === selectedMetadata.hostInstanceId && entry.target.documentId === selectedMetadata.documentId)?.target;
      const inventory = catalog.operations.filter(operation => operation.source === 'host' && operation.scope === 'GhDocument' && operation.targetKind === 'Grasshopper' && operation.name === 'gh_list_components' && operation.version === '1.0.0');
      if (document?.kind === 'host_selector' && document.scope === 'GhDocument' && catalog.hostStatus === 'Ready' && inventory.length === 1) {
        const components = await discoverGhComponents(this.router, this.deviceId, document, inventory[0]!, Math.max(0, 10_000 - (performance.now() - discoveryStarted)));
        const available = Math.max(0, 2048 - targets.targets.length);
        targets.targets.push(...components.targets.slice(0, available));
        if (!components.complete || components.targets.length > available) targets.completeness = 'partial';
      } else targets.completeness = 'partial';
    }
    if (!request.includeTargets) targets.targets = [];
    let capabilityProfiles: DiscoveryResult['capabilityProfiles'];
    if (profileContext) {
      const runtimes = new Map<Record<string, unknown>, NonNullable<CapabilityCatalog['runtimeEnvironments']>[number]>();
      if (request.observeCapabilityProfiles) await Promise.all(instances.slice(0, 16).filter(instance => field(instance, 'kind') === 'Rhino' && field(instance, 'state') === 'Ready' && isUuid(field(instance, 'hostInstanceId'))).map(async instance => {
        const host = text(field(instance, 'hostInstanceId'));
        const document = array(field(instance, 'documents')).find(value => isUuid(field(value, 'documentId')));
        const lane = array(field(instance, 'lanes')).find(value => field(value, 'name') === 'AiMo.Rhino' && field(value, 'state') === 'Ready');
        if (!document || !lane) return;
        const fingerprint = text(field(lane, 'catalogHash'));
        try {
          let raw = fingerprint ? this.probeAdvertisements.get(fingerprint) : undefined;
          if (!raw && this.router.describeLane) {
            raw = await this.router.describeLane(host, 'AiMo.Rhino');
            if (fingerprint && field(raw, 'catalogHash') === fingerprint) {
              if (this.probeAdvertisements.size >= 128) this.probeAdvertisements.delete(this.probeAdvertisements.keys().next().value!);
              this.probeAdvertisements.set(fingerprint, raw);
            }
          }
          if (!raw || field(raw, 'catalogHash') !== fingerprint) return;
          const version = ['1.1.0', '1.0.0'].find(version => array(field(raw, 'operations')).some(operation => field(operation, 'name') === 'observe_runtime_environment'
            && field(operation, 'version') === version && field(operation, 'targetKind') === 'Rhino' && field(operation, 'scope') === 'RhinoDocument'
            && (field(operation, 'mutability') === 'ReadOnly' || field(operation, 'mutability') === 0)));
          if (!version) return;
          const runtime = await observeRuntimeEnvironment(this.router, host, text(field(document, 'documentId')), 10000 - (performance.now() - discoveryStarted), version);
          if (runtime) runtimes.set(instance, runtime);
        } catch { }
      }));
      capabilityProfiles = [capabilityProfile(undefined, routerStatus, catalog.routerStatus === 'Ready' ? this.router.validatedControlVersion : undefined, undefined, profileContext),
        ...instances.filter(instance => isUuid(field(instance, 'hostInstanceId')) && ['Rhino', 'Grasshopper'].includes(text(field(instance, 'kind')))).map(instance => {
          const rhino = field(instance, 'kind') === 'Rhino' ? instance : instances.find(value => field(value, 'kind') === 'Rhino'
            && Number(field(value, 'processId')) > 0 && field(value, 'processId') === field(instance, 'processId')
            && field(value, 'processStartUtc') === field(instance, 'processStartUtc'));
          const runtime = rhino ? runtimes.get(rhino) : undefined;
          return capabilityProfile(instance, routerStatus, catalog.routerStatus === 'Ready' ? this.router.validatedControlVersion : undefined,
            runtime ? { ...runtime, hostInstanceId: text(field(instance, 'hostInstanceId')) } : undefined, profileContext);
        })];
    }
    if (capabilityProfiles && selectedMetadata) {
      const selectedProfile = capabilityProfiles.find(value => value.hostInstanceId === selectedMetadata.hostInstanceId && value.profile.targetKind === selectedMetadata.targetKind);
      if (selectedProfile) {
        selectedProfile.catalogLaneFingerprints = catalogLaneFingerprints;
        if (selectedProfile.runtimeObservation) catalog.runtimeEnvironments = [selectedProfile.runtimeObservation];
      }
    }
    const result = assertContract<DiscoveryResult>('DiscoveryResult', { targets, capabilities: catalog, ...(capabilityProfiles ? { capabilityProfiles } : {}) });
    const hostProcess = request.target && instancesObserved ? observeHostProcess(request.target, instances) : undefined;
    if (hostProcess) this.processObservations.set(result, hostProcess);
    return result;
  }
  /**
   * Every escaping error is tagged with the stage it escaped from (the error itself is rethrown
   * unchanged), so a pre-dispatch failure reports where preparation stopped, not only that it did.
   */
  async prepare(submit: ExecutionSubmit, routerRunId: string): Promise<PreparedRequest> {
    const progress: { stage: FailureStage } = { stage: 'admission' };
    try { return await this.prepareInStages(submit, routerRunId, progress); }
    catch (error) { throw atStage(error, progress.stage); }
  }
  private async prepareInStages(submit: ExecutionSubmit, routerRunId: string, progress: { stage: FailureStage }): Promise<PreparedRequest> {
    assertContract('ExecutionSubmit', submit);
    if (submit.target.deviceId !== this.deviceId) throw new ConnectorFailure('device_mismatch', 'Execution is addressed to another device.', 'auth');
    const remaining = Date.parse(submit.deadlineUtc) - Date.now();
    if (remaining <= 0 || remaining > 600_000) throw new ConnectorFailure('request_expired_or_horizon', 'Execution deadline must be in the next 600 seconds.');
    progress.stage = 'discovery';
    const discovery = await this.discover({ includeTargets: true, includeCapabilities: true, target: submit.target });
    progress.stage = 'target_validation';
    const metadata = metadataOf(submit.target);
    const call = submit.operationOrCode;
    const fileReads: DeviceFileRead[] = [];
    const outputPolicy = call.kind === 'operation' ? managedOutputPolicy('host', call.name, call.version, metadata?.scope ?? '') : undefined;
    // host-integration 9.4: the merged save writes a managed output only when it names a Path; an in-place save carries none.
    const managedSave = call.kind === 'operation' && writesManagedOutput(outputPolicy, call.parameters);
    const outputError = managedOutputError(call, submit.target, submit.managedOutput);
    if (outputError) throw new ConnectorFailure(outputError.code, outputError.message);
    let managedOutputPath: string | undefined;
    if (call.kind === 'sequence' && metadata?.targetKind === 'Grasshopper' && call.steps.some(step => step.kind === 'code') && call.steps.some(step => step.kind === 'operation')) throw new ConnectorFailure('sequence_scope_unsupported', 'Current Router cannot preserve one frozen component across mixed Grasshopper operation/code scopes.', 'capability');
    if (metadata) {
      const observed = discovery.targets.targets.find(entry => {
        const candidate = metadataOf(entry.target);
        return candidate?.hostInstanceId === metadata.hostInstanceId && candidate.targetKind === metadata.targetKind && candidate.scope === (metadata.scope === 'GhComponent' && submit.target.kind === 'host_handle' ? 'GhDocument' : metadata.scope)
          && (!('documentId' in metadata) || ('documentId' in candidate && candidate.documentId === metadata.documentId))
          && (submit.target.kind !== 'host_selector' || metadata.scope !== 'GhComponent' || candidate.scope === 'GhComponent' && candidate.componentId === metadata.componentId);
      });
      if (!observed || observed.availability !== 'Ready') throw new ConnectorFailure('target_not_observed', 'The frozen target is not available in current discovery.', 'capability');
    }
    const options = {
      hostInstanceId: metadata?.hostInstanceId, targetKind: metadata?.targetKind ?? 'Rhino', scope: metadata?.scope ?? 'Host',
      documentId: metadata && 'documentId' in metadata ? metadata.documentId : undefined,
      instanceId: metadata && 'componentId' in metadata ? metadata.componentId : undefined,
      targetRef: submit.target.kind === 'host_handle' ? submit.target.opaqueHandle : undefined,
      agentId: submit.agentId, conversationId: submit.conversationId, timeoutSeconds: Math.max(1, Math.min(600, remaining / 1000)),
    };
    if (call.kind === 'sequence' && call.steps.some(step => step.kind === 'operation') && metadata?.scope !== (metadata?.targetKind === 'Grasshopper' ? 'GhDocument' : 'RhinoDocument')) throw new ConnectorFailure('sequence_scope_unsupported', 'Current Router operation sequences require one frozen document scope.', 'capability');
    if (call.kind === 'compose' && call.action === 'ComponentApply' && (metadata?.targetKind !== 'Grasshopper' || metadata.scope !== 'GhComponent' || !discovery.capabilities.codeLanes.includes('GhCode'))) throw new ConnectorFailure('compose_target_unsupported', 'ComponentApply requires an explicitly selected Grasshopper component and an advertised GH code lane.', 'capability');
    // Envelope keepInputs (host-integration 9.2) only to a Router that reports passing it through; an older Router
    // would refuse the unknown field after admission, so refuse here with a stable code before any dispatch.
    const operationSteps = call.kind === 'operation' ? [call] : call.kind === 'sequence' ? call.steps : [];
    if (operationSteps.some(step => step.kind === 'operation' && step.keepInputs !== undefined)) {
      progress.stage = 'discovery';
      if (!routerSupportsKeepInputs(await this.router.status())) throw new ConnectorFailure('router_feature_unavailable', 'This Router does not accept keepInputs; omit it (inputs are kept) or update the Router.', 'capability');
    }
    const prepareStep = async (step: CodeCall | OperationCall, stepIndex?: number): Promise<Record<string, unknown>> => {
      progress.stage = 'target_validation';
      if (step.kind === 'code') {
        if (!discovery.capabilities.codeLanes.includes(step.lane)) throw new ConnectorFailure('code_lane_unavailable', 'The requested code lane is not currently advertised.', 'capability');
        progress.stage = 'input_download';
        const input = await this.artifacts.download(step.codeArtifactRef, submit, routerRunId);
        progress.stage = 'code_decode';
        if (input.bytes.length > 4 * 1024 * 1024) throw new ConnectorFailure('router_payload_too_large', 'Code exceeds the Router payload limit.');
        const fullCode = new TextDecoder('utf-8', { fatal: true }).decode(input.bytes);
        progress.stage = 'input_download';
        const supportFiles = await prepareSupportFiles(step, stepIndex !== undefined, discovery.capabilities.codeLanes, input.bytes.length, this.artifacts, submit, routerRunId);
        progress.stage = 'request_build';
        const result = stepIndex === undefined ? codeRun(fullCode, options) : sequenceStep(step.lane, { code: fullCode, expectedGeneration: step.expectedGeneration, description: step.description });
        if (supportFiles) result.supportFiles = supportFiles;
        if (step.expectedGeneration !== undefined) result.expectedGeneration = step.expectedGeneration;
        return result;
      }
      const source = metadata ? 'host' : 'router';
      const expectedScope = stepIndex === undefined ? options.scope : metadata?.targetKind === 'Grasshopper' ? 'GhDocument' : 'RhinoDocument';
      const unavailable = unsupportedFileOperation(source, step.name, step.version, expectedScope);
      if (unavailable) throw new ConnectorFailure('connector_operation_unsupported', unavailable, 'capability');
      const capability = discovery.capabilities.operations.find(operation => operation.name === step.name && operation.version === step.version && operation.source === source && operation.scope === expectedScope && (operation.targetKind === 'Any' || operation.targetKind === options.targetKind));
      if (!capability) throw new ConnectorFailure('operation_not_supported', 'Operation name, exact version, source, or scope does not match the observed catalog.', 'capability');
      const policies = matchingFilePolicies(source, step.name, step.version, expectedScope);
      progress.stage = 'request_build';
      const parameters = structuredClone(step.parameters) as Record<string, unknown>;
      rejectRemotePaths(parameters);
      if (managedSave) {
        if (!this.artifacts.allocateOutput) throw new ConnectorFailure('managed_output_unavailable', 'Connector managed output allocation is unavailable.');
        managedOutputPath = this.artifacts.allocateOutput(submit.managedOutput!.name, routerRunId);
        parameters.Path = managedOutputPath;
      }
      for (const binding of submit.inputBindings.filter(candidate => candidate.slot.kind === 'parameter' && candidate.slot.stepIndex === stepIndex)) {
        if (binding.slot.kind !== 'parameter' || !capability.fileParameterPointers.includes(binding.slot.pointer)) throw new ConnectorFailure('input_slot_not_permitted', 'Input binding is not a declared file parameter.');
        progress.stage = 'input_download';
        const input = await this.artifacts.download(binding.artifactRef, submit, routerRunId);
        progress.stage = 'request_build';
        const policy = policies.find(candidate => candidate.pointer === (binding.slot.kind === 'parameter' ? binding.slot.pointer : ''));
        if (!policy || !policy.extensions.includes(extname(input.path).toLowerCase())) throw new ConnectorFailure('input_file_type_unsupported', 'Input artifact format is not permitted for this file parameter.');
        if (policy.devicePathOnly) throw new ConnectorFailure('input_slot_not_permitted', 'This file parameter accepts only a device path this device reported as a saved document.');
        setParameter(parameters, binding.slot.pointer, input.path);
      }
      for (const input of submit.deviceFileInputs?.filter(candidate => candidate.slot.stepIndex === stepIndex) ?? []) {
        if (!capability.fileParameterPointers.includes(input.slot.pointer)) throw new ConnectorFailure('input_slot_not_permitted', 'Device file input is not a declared file parameter.');
        if (submit.inputBindings.some(binding => binding.slot.kind === 'parameter' && binding.slot.stepIndex === stepIndex && binding.slot.pointer === input.slot.pointer)) throw new ConnectorFailure('input_slot_conflict', 'A file parameter cannot take both an artifact and a device path.');
        const policy = policies.find(candidate => candidate.pointer === input.slot.pointer);
        if (!policy || !policy.extensions.includes(extname(input.path).toLowerCase())) throw new ConnectorFailure('input_file_type_unsupported', 'Device file format is not permitted for this file parameter.');
        // Only a path this device's own hosts reported as a saved document; the Cloud cannot name other local files.
        const reported = this.documentPaths.reported(input.path);
        if (!reported) throw new ConnectorFailure('device_path_not_reported', 'This path was not reported by this device as a saved document. Open it once in Rhino or Grasshopper first.', 'auth');
        setParameter(parameters, input.slot.pointer, reported);
        // Keep exact-byte evidence for host-discovered paths independently of registered inputs.
        const read = await readDeviceFile(input.slot, reported);
        if (read) fileReads.push({ ...read, path: input.path });
      }
      for (const binding of submit.deviceFileBindings?.filter(candidate => candidate.slot.stepIndex === stepIndex) ?? []) {
        if (!capability.fileParameterPointers.includes(binding.slot.pointer)) throw new ConnectorFailure('input_slot_not_permitted', 'Registered device input is not a declared file parameter.');
        if (submit.inputBindings.some(input => input.slot.kind === 'parameter' && input.slot.stepIndex === stepIndex && input.slot.pointer === binding.slot.pointer) || submit.deviceFileInputs?.some(input => input.slot.stepIndex === stepIndex && input.slot.pointer === binding.slot.pointer)) throw new ConnectorFailure('input_slot_conflict', 'A file parameter requires exactly one frozen input source.');
        if (!this.localFiles) throw new ConnectorFailure('connector_capability_unsupported', 'Registered device input reader is unavailable.', 'capability');
        const path = await this.localFiles.resolve(binding.fileRef, submit);
        const policy = policies.find(candidate => candidate.pointer === binding.slot.pointer);
        if (!policy || !policy.extensions.includes(extname(path).toLowerCase())) throw new ConnectorFailure('input_file_type_unsupported', 'Registered device input format is not permitted for this file parameter.');
        setParameter(parameters, binding.slot.pointer, path);
      }
      for (const pointer of capability.fileParameterPointers) {
        const bound = submit.inputBindings.some(binding => binding.slot.kind === 'parameter' && binding.slot.stepIndex === stepIndex && binding.slot.pointer === pointer)
          || !!submit.deviceFileInputs?.some(input => input.slot.stepIndex === stepIndex && input.slot.pointer === pointer)
          || !!submit.deviceFileBindings?.some(input => input.slot.stepIndex === stepIndex && input.slot.pointer === pointer);
        const policy = policies.find(candidate => candidate.pointer === pointer)!;
        if (!bound && (policy.required || (parameters[pointer.slice(1)] !== undefined && parameters[pointer.slice(1)] !== ''))) throw new ConnectorFailure('file_binding_required', 'File parameters require an authorized immutable artifact binding.');
      }
      assertSchema(capability.parameterSchema, parameters);
      const keepInputs = step.keepInputs !== undefined ? { keepInputs: step.keepInputs } : {};
      return stepIndex === undefined ? operationRun(step.name, step.version, { ...options, parameters, expectedGeneration: step.expectedGeneration, ...keepInputs }) : sequenceStep('Operation', { operation: step.name, operationVersion: step.version, parameters, expectedGeneration: step.expectedGeneration, description: step.description, ...keepInputs });
    };
    let prepared: PreparedRequest;
    if (call.kind === 'operation' || call.kind === 'code') prepared = { verb: 'Execute', request: await prepareStep(call) };
    else if (call.kind === 'sequence') {
      const steps: Record<string, unknown>[] = [];
      for (let index = 0; index < call.steps.length; index++) steps.push(await prepareStep(call.steps[index]!, index));
      prepared = { verb: 'Sequence', request: sequenceRequest(metadata!.hostInstanceId, steps, { ...options, onFailure: call.onFailure }) };
    } else {
      progress.stage = 'request_build';
      rejectRemotePaths(call.spec);
      prepared = { verb: 'Compose', request: composeRequest(call.action, metadata!.hostInstanceId, { ...call.spec }, options) };
      if (call.langInCN !== undefined) prepared.request.langInCN = call.langInCN;
    }
    // Helpers generate identities/deadlines: overwrite exactly once before journal persistence.
    if (metadata?.targetKind === 'Grasshopper' && metadata.rhinoDocumentId) {
      progress.stage = 'target_validation';
      const rhino = discovery.targets.targets.some(entry => {
        const candidate = metadataOf(entry.target);
        return candidate?.targetKind === 'Rhino' && candidate.scope === 'RhinoDocument' && candidate.hostInstanceId === metadata.hostInstanceId && candidate.documentId === metadata.rhinoDocumentId && entry.availability === 'Ready';
      });
      if (!rhino) throw new ConnectorFailure('rhino_output_not_observed', 'The exact Rhino output document is no longer observed.', 'capability');
      const selector = object(prepared.request.target);
      selector.rhinoDocumentId = metadata.rhinoDocumentId; prepared.request.target = selector;
    }
    progress.stage = 'request_build';
    if (managedOutputPath) prepared.managedOutputPath = managedOutputPath;
    if (fileReads.length) prepared.deviceFileReads = fileReads;
    prepared.request.runId = routerRunId;
    prepared.request.deadlineUtc = submit.deadlineUtc;
    prepared.frame = { v: 3, requestId: randomUUID(), runId: '00000000-0000-0000-0000-000000000000', verb: prepared.verb,
      ...(prepared.verb === 'Execute' ? { execute: { run: prepared.request } } : prepared.verb === 'Sequence' ? { sequence: prepared.request } : { compose: prepared.request }) };
    const bytes = Buffer.byteLength(JSON.stringify(prepared.request), 'utf8');
    if (bytes > 4 * 1024 * 1024 || Buffer.byteLength(JSON.stringify({ v: 3, requestId: routerRunId, ...prepared }), 'utf8') > MAX_FRAME_BYTES) throw new ConnectorFailure('router_payload_too_large', 'Expanded Router payload exceeds its published size limit.');
    // A read-only status observation, like discovery: it never crosses the dispatch boundary.
    progress.stage = 'discovery';
    prepared.routerObservation = await observeRouter(this.router);
    if (submit.deviceFileBindings?.length) this.frozenDeviceInputs.set(prepared, submit);
    const hostProcess = this.processObservations.get(discovery);
    if (hostProcess) prepared.hostProcess = hostProcess;
    return prepared;
  }
  async dispatch(prepared: PreparedRequest): Promise<DispatchResponse> {
    const submit = this.frozenDeviceInputs.get(prepared);
    if (submit) {
      try { for (const binding of submit.deviceFileBindings ?? []) await this.localFiles!.resolve(binding.fileRef, submit); }
      catch (error) { throw new DeviceFileDispatchRefusal(error instanceof ConnectorFailure ? error.code : 'device_file_unavailable', error instanceof ConnectorFailure ? error.message : 'Device input cannot be verified before execution.', error instanceof ConnectorFailure ? error.category : 'storage'); }
    }
    if (this.router.call && prepared.frame) {
      // Reference call() preserves explicitly supplied frame fields, including our fixed requestId.
      const frame = await this.router.call(prepared.frame);
      return { frame, value: object(field(frame, prepared.verb === 'Execute' ? 'execution' : prepared.verb === 'Sequence' ? 'sequence' : 'composer')) };
    }
    const value = await (prepared.verb === 'Execute' ? this.router.execute(prepared.request) : prepared.verb === 'Sequence' ? this.router.sequence(prepared.request) : this.router.compose(prepared.request));
    return { value };
  }
}

function rejectRemotePaths(value: unknown): void {
  if (typeof value === 'string' && /^(?:[A-Za-z]:[\\/]|\\\\|\/|\.\.?[\\/])/.test(value)) throw new ConnectorFailure('remote_path_forbidden', 'Use immutable artifact references instead of local filesystem paths.');
  if (Array.isArray(value)) value.forEach(rejectRemotePaths);
  else if (value && typeof value === 'object') Object.values(value).forEach(rejectRemotePaths);
}
function setParameter(parameters: Record<string, unknown>, pointer: string, path: string): void {
  const keys = pointer.slice(1).split('/').map(key => key.replace(/~1/g, '/').replace(/~0/g, '~'));
  if (keys.some(key => ['__proto__', 'prototype', 'constructor'].includes(key))) throw new ConnectorFailure('input_slot_invalid', 'Reserved parameter path is forbidden.');
  let target = parameters;
  for (const key of keys.slice(0, -1)) {
    if (!Object.hasOwn(target, key) || !target[key] || typeof target[key] !== 'object' || Array.isArray(target[key])) throw new ConnectorFailure('input_slot_invalid', 'File parameter parent does not exist in the operation input.');
    target = target[key] as Record<string, unknown>;
  }
  target[keys.at(-1)!] = path;
}
