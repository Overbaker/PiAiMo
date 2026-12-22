// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { nativeExactOpenModelText } from './native-exact-open-model.text.js';
import { assertContract } from '@aimo/contracts/web';
import type { ArtifactRef, CanvasDocumentActionReceipt, CapabilityCatalog, DesignGhInterface, DesignModuleRecord, DesignModuleVersion, DesignModuleVersionRef, DesignModuleView, DesignNativeModuleBinding, DesignNativeModuleOrigin, DesignNativeModuleRebind, DesignNativeOpenPlan, Device, TargetAddress, TargetList } from '@aimo/contracts/web';
import { ApiFailure, type ApiClient } from '../api.js';
import { targetKey, targetMetadata } from '../target-presentation.js';
import type { ConfirmedExactOpen } from './document-action-journal.js';

/** Host operation the cloud plans for an exact open (AiMo.Grasshopper GhExactDefinitionOperations). */
export const EXACT_OPEN_OPERATION = { name: 'gh_open_exact_definition', version: '1.0.0' } as const;

/**
 * Every refusal the exact-open, binding and publish-return paths can return, in the words a designer
 * reads. Unknown codes keep the service message so nothing is hidden behind a generic text.
 */
const refusals: Record<string, string> = {
  document_target_invalid: nativeExactOpenModelText.targetInvalid,
  document_target_stale: nativeExactOpenModelText.targetStale,
  document_exact_open_unavailable: nativeExactOpenModelText.exactOpenUnavailable,
  document_capability_unavailable: nativeExactOpenModelText.capabilityUnavailable(EXACT_OPEN_OPERATION.name, EXACT_OPEN_OPERATION.version),
  document_capability_ambiguous: nativeExactOpenModelText.capabilityAmbiguous,
  document_open_unavailable: nativeExactOpenModelText.openUnavailable,
  document_action_shape: nativeExactOpenModelText.actionShape,
  document_action_conflict: nativeExactOpenModelText.actionConflict,
  document_action_unresolved: nativeExactOpenModelText.actionUnresolved,
  document_action_user_required: nativeExactOpenModelText.userRequired,
  document_identity_unconfirmed: nativeExactOpenModelText.identityUnconfirmed,
  document_identity_reused: nativeExactOpenModelText.identityReused,
  document_action_failed: nativeExactOpenModelText.actionFailed,
  native_open_adapter_unavailable: nativeExactOpenModelText.adapterUnavailable,
  module_kind_invalid: nativeExactOpenModelText.kindInvalid,
  module_source_changed: nativeExactOpenModelText.sourceChanged,
  module_source_unavailable: nativeExactOpenModelText.sourceUnavailable,
  module_project_mismatch: nativeExactOpenModelText.projectMismatch,
  native_open_operation_invalid: nativeExactOpenModelText.operationInvalid,
  native_open_input_invalid: nativeExactOpenModelText.inputInvalid,
  native_open_execution_missing: nativeExactOpenModelText.executionMissing,
  native_open_execution_invalid: nativeExactOpenModelText.executionInvalid,
  native_open_unconfirmed: nativeExactOpenModelText.openUnconfirmed,
  native_open_receipt_missing: nativeExactOpenModelText.receiptMissing,
  native_open_receipt_invalid: nativeExactOpenModelText.receiptInvalid,
  native_open_effects_unverified: nativeExactOpenModelText.effectsUnverified,
  native_binding_missing: nativeExactOpenModelText.bindingMissing,
  native_binding_invalid: nativeExactOpenModelText.bindingInvalid,
  native_rebind_invalid: nativeExactOpenModelText.rebindInvalid,
  native_rebind_request_conflict: nativeExactOpenModelText.rebindConflict,
  native_rebind_target_mismatch: nativeExactOpenModelText.rebindTargetMismatch,
  native_rebind_content_mismatch: nativeExactOpenModelText.rebindContentMismatch,
  native_rebind_content_unverified: nativeExactOpenModelText.rebindContentUnverified,
  native_return_format_mismatch: nativeExactOpenModelText.returnFormatMismatch,
  native_return_owner_required: nativeExactOpenModelText.returnOwnerRequired,
  native_return_stale: nativeExactOpenModelText.returnStale,
  native_return_target_changed: nativeExactOpenModelText.returnTargetChanged,
  native_return_baseline_unverified: nativeExactOpenModelText.returnBaselineUnverified,
  native_return_baseline_invalid: nativeExactOpenModelText.returnBaselineInvalid,
  native_return_adapter_unavailable: nativeExactOpenModelText.returnAdapterUnavailable,
  native_return_request_conflict: nativeExactOpenModelText.returnConflict,
  workflow_user_required: nativeExactOpenModelText.workflowUserRequired,
  network_unavailable: nativeExactOpenModelText.networkUnavailable,
};

export function nativeRefusalMessage(error: unknown): string {
  if (error instanceof ApiFailure) {
    const known = refusals[error.detail.code];
    if (error.detail.code === 'document_action_failed') return nativeExactOpenModelText.refusalWithExplanation(known, error.detail.message ? nativeExactOpenModelText.hostExplanation(error.detail.message) : '');
    if (known) return known;
    return nativeExactOpenModelText.unknownRefusal(error.detail.code, error.detail.message);
  }
  return error instanceof Error ? error.message : nativeExactOpenModelText.unconfirmed;
}
export const refusalCode = (error: unknown): string | undefined => error instanceof ApiFailure ? error.detail.code : undefined;

const reasons: Record<string, string> = {
  gh_archive_reader_unavailable: nativeExactOpenModelText.archiveReaderUnavailable,
  gh_file_format_unverified: nativeExactOpenModelText.fileFormatUnverified,
  gh_public_interface_unverified: nativeExactOpenModelText.interfaceUnverified,
  gh_public_interface_mismatch: nativeExactOpenModelText.interfaceMismatch,
  gh_plugin_requirements_unverified: nativeExactOpenModelText.pluginRequirementsUnverified,
  gh_data_tree_unverified: nativeExactOpenModelText.dataTreeUnverified,
  gh_data_tree_mismatch: nativeExactOpenModelText.dataTreeMismatch,
  execution_context_required: nativeExactOpenModelText.executionContextRequired,
  environment_observation_stale: nativeExactOpenModelText.environmentStale,
  execution_target_mismatch: nativeExactOpenModelText.executionTargetMismatch,
  executor_unavailable: nativeExactOpenModelText.executorUnavailable,
  executor_not_registered: nativeExactOpenModelText.executorNotRegistered,
  required_plugin_unavailable: nativeExactOpenModelText.pluginUnavailable,
  runtime_version_mismatch: nativeExactOpenModelText.runtimeMismatch,
  source_changed: nativeExactOpenModelText.changed,
  source_unavailable: nativeExactOpenModelText.unavailable,
  module_source_unavailable: nativeExactOpenModelText.moduleSourceUnavailable,
  module_stale: nativeExactOpenModelText.moduleStale,
};
export const interfaceReasonText = (reason: string): string => reasons[reason] ?? reason;

const pluginStatus = { observed: nativeExactOpenModelText.pluginObserved, missing: nativeExactOpenModelText.pluginMissing, version_unrecorded: nativeExactOpenModelText.versionUnrecorded, unobserved: nativeExactOpenModelText.unobserved } as const;

export interface InterfacePresentation {
  verified: boolean;
  /** One line for the card at detail zoom. */
  summary: string;
  parameters: Array<{ id: string; label: string; range: string }>;
  ports: string;
  plugins: Array<{ id: string; label: string; status: string; attention: boolean }>;
  limits: string[];
}

/** Archived facts only: never a solve, and "not observed" never means missing. */
export function presentGhInterface(value: DesignGhInterface): InterfacePresentation {
  const report = value.report;
  const limits = [...new Set([
    ...(report.verified && !report.dependenciesComplete ? [nativeExactOpenModelText.incompletePlugins] : []),
    ...(report.objectTypesWithoutLibrary > 0 ? [nativeExactOpenModelText.unrecordedObjects(report.objectTypesWithoutLibrary)] : []),
    ...value.availability.reasons.map(interfaceReasonText).filter(text => report.verified || text !== interfaceReasonText(report.reason ?? 'gh_file_format_unverified')),
    ...(value.availability.archived ? [] : [nativeExactOpenModelText.sourceArchived]),
  ])];
  const plugins = report.plugins.map(plugin => ({ id: plugin.id, label: nativeExactOpenModelText.pluginLabel(plugin.name, plugin.version ? nativeExactOpenModelText.pluginVersion(plugin.version) : ''), status: pluginStatus[plugin.status], attention: plugin.status !== 'observed' }));
  const attention = plugins.filter(plugin => plugin.attention).length;
  const summary = !report.verified ? nativeExactOpenModelText.unverifiedSummary(interfaceReasonText(report.reason ?? 'gh_file_format_unverified'))
    : [nativeExactOpenModelText.parameterCount(report.parameters.length), nativeExactOpenModelText.portCounts(report.portCount.input, report.portCount.output), plugins.length ? nativeExactOpenModelText.plugins(plugins.length, attention ? nativeExactOpenModelText.attention(attention) : '') : nativeExactOpenModelText.noPlugins].join(nativeExactOpenModelText.separator);
  return {
    verified: report.verified, summary, limits, plugins,
    parameters: report.parameters.map(parameter => ({ id: parameter.id, label: parameter.nickname && parameter.nickname !== parameter.name ? nativeExactOpenModelText.parameterName(parameter.name, parameter.nickname) : parameter.name, range: nativeExactOpenModelText.parameterRange(parameter.minimum, parameter.maximum, parameter.value) })),
    ports: report.verified ? nativeExactOpenModelText.ports(report.portCount.input, report.portCount.output, report.trees.length ? nativeExactOpenModelText.dataTrees(report.trees.length) : '') : nativeExactOpenModelText.portsUnverified,
  };
}

export interface ExactOpenHost {
  target: TargetAddress; key: string; label: string;
  /** Empty when the host can receive the planned open now. */
  blockers: string[];
  catalog?: CapabilityCatalog;
}

/** Grasshopper Host targets the user can choose; nothing is guessed from names or focus. */
export function exactOpenHosts(devices: Device[], targetLists: TargetList[], catalogs: CapabilityCatalog[]): ExactOpenHost[] {
  return targetLists.flatMap(list => {
    const device = devices.find(value => value.deviceId === list.deviceId), catalog = catalogs.find(value => value.deviceId === list.deviceId);
    return list.targets.flatMap(entry => {
      const metadata = targetMetadata(entry.target);
      if (!metadata || metadata.targetKind !== 'Grasshopper' || metadata.scope !== 'Host') return [];
      const blockers: string[] = [];
      if (device?.connectionState !== 'online') blockers.push(nativeExactOpenModelText.deviceOffline);
      if (entry.availability !== 'Ready') blockers.push(nativeExactOpenModelText.hostNotReady);
      if (!catalog || catalog.completeness === 'unknown') blockers.push(nativeExactOpenModelText.capabilitiesUnobserved);
      else if (!catalog.operations.some(value => value.name === EXACT_OPEN_OPERATION.name && value.version === EXACT_OPEN_OPERATION.version && value.source === 'host' && value.mutability === 'mutating' && (value.targetKind === 'Grasshopper' || value.targetKind === 'Any') && value.scope === 'Host'))
        blockers.push(nativeExactOpenModelText.missingOperation(EXACT_OPEN_OPERATION.name, EXACT_OPEN_OPERATION.version));
      return [{ target: entry.target, key: targetKey(entry.target), label: nativeExactOpenModelText.hostLabel(device?.displayName ?? list.deviceId, metadata.hostInstanceId.slice(0, 8)), blockers, ...(catalog ? { catalog } : {}) }];
    });
  });
}

const effectText: Record<string, string> = {
  adds_gh_document_to_session: nativeExactOpenModelText.addsDocument,
  loads_component_types: nativeExactOpenModelText.loadsTypes,
  solve: nativeExactOpenModelText.solve, save: nativeExactOpenModelText.save, file_path: nativeExactOpenModelText.filePath, canvas_focus: nativeExactOpenModelText.canvasFocus,
};

export interface OpenPlanPresentation {
  entry: string;
  will: string[];
  wont: string;
  focus: string;
  /** `note` items inform but do not block; the host has the final say on plugins and environment. */
  preconditions: Array<{ level: 'ok' | 'note' | 'blocked'; text: string }>;
  blockers: string[];
  canOpen: boolean;
}

/** What the exact open will do, what it will not do, and what must hold first. */
export function presentOpenPlan(plan: DesignNativeOpenPlan, host: ExactOpenHost | undefined, binding: DesignNativeModuleBinding | null | undefined, facts?: InterfacePresentation): OpenPlanPresentation {
  const entry = plan.entry;
  const preconditions: OpenPlanPresentation['preconditions'] = [
    { level: !!host && host.blockers.length === 0 ? 'ok' : 'blocked', text: host ? nativeExactOpenModelText.host(host.label, host.blockers.length ? nativeExactOpenModelText.blockers(host.blockers.join(nativeExactOpenModelText.reasonSeparator)) : '') : nativeExactOpenModelText.noHost },
    { level: binding === undefined ? 'note' : 'ok', text: binding ? nativeExactOpenModelText.binding(binding.sourceTarget.deviceId, binding.documentId.slice(0, 8), binding.generation) : binding === null ? nativeExactOpenModelText.noBinding : nativeExactOpenModelText.loadingBinding },
    ...(facts?.plugins.filter(plugin => plugin.attention).map(plugin => ({ level: 'note' as const, text: nativeExactOpenModelText.plugin(plugin.label, plugin.status) })) ?? []),
    ...(facts?.limits.map(limit => ({ level: 'note' as const, text: nativeExactOpenModelText.limit(limit) })) ?? []),
  ];
  const blockers = [...(host ? host.blockers : [nativeExactOpenModelText.chooseHost])];
  return {
    entry: nativeExactOpenModelText.entry(entry.path, entry.format.toUpperCase(), entry.byteLength.toLocaleString('zh-CN'), entry.contentHash.replace(/^sha256:/, '').slice(0, 12)),
    will: plan.effects.declared.map(value => effectText[value] ?? value),
    wont: nativeExactOpenModelText.excluded(plan.effects.excluded.map(value => effectText[value] ?? value).join(nativeExactOpenModelText.effectSeparator)),
    focus: plan.focus.available ? nativeExactOpenModelText.focusAvailable : nativeExactOpenModelText.focusUnavailable,
    preconditions, blockers, canOpen: blockers.length === 0,
  };
}

/** Newer versions are reported, never adopted: references stay pinned until the user changes them. */
export function newerVersion(ref: DesignModuleVersionRef, record: Pick<DesignModuleRecord, 'versions'> | undefined): number | undefined {
  const latest = record?.versions.length ? Math.max(...record.versions) : undefined;
  return latest !== undefined && latest > ref.version ? latest : undefined;
}

export interface ModuleFacts { kind: string; title: string; record?: DesignModuleRecord; iface?: DesignGhInterface; interfaceError?: string }
/**
 * Shared, per-account read cache so many cards referencing one module version cost one set of
 * requests. A publish invalidates the module so every card sees its new version.
 */
export class ModuleFactsCache {
  private readonly entries = new Map<string, Promise<ModuleFacts>>();
  private readonly listeners = new Set<() => void>();
  private epoch = 0;
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  revision = (): number => this.epoch;
  load(api: ApiClient, scope: string, ref: DesignModuleVersionRef): Promise<ModuleFacts> {
    const key = JSON.stringify([scope, ref.moduleId, ref.version]);
    let entry = this.entries.get(key);
    if (!entry) {
      entry = (async () => {
        const [version, view] = await Promise.all([
          api.request<DesignModuleVersion>('getDesignModuleVersion', { params: { id: ref.moduleId, version: String(ref.version) } }),
          api.request<DesignModuleView>('getDesignModule', { params: { id: ref.moduleId } }).catch(() => undefined),
        ]);
        const facts: ModuleFacts = { kind: version.manifest.kind, title: version.manifest.title, ...(view ? { record: view.module } : {}) };
        if (version.manifest.kind !== 'gh_definition') return facts;
        try { facts.iface = await api.request<DesignGhInterface>('getDesignGhInterface', { params: { id: ref.moduleId, version: String(ref.version) } }); }
        catch (error) { facts.interfaceError = nativeRefusalMessage(error); }
        return facts;
      })();
      entry.catch(() => { if (this.entries.get(key) === entry) this.entries.delete(key); });
      this.entries.set(key, entry);
    }
    return entry;
  }
  invalidate(moduleId: string): void {
    for (const key of [...this.entries.keys()]) if ((JSON.parse(key) as string[])[1] === moduleId) this.entries.delete(key);
    this.epoch++; for (const listener of this.listeners) listener();
  }
}
export const moduleFacts = new ModuleFactsCache();

/** The last verified exact open of one module version, kept until it is bound or replaced. */
export interface OpenedDocument { moduleRef: DesignModuleVersionRef; openExecutionId: string; target: TargetAddress; openedAt: string }
interface PendingBind extends OpenedDocument { captureId: string; bindId: string; snapshot?: { executionId: string; snapshotRef: ArtifactRef } }
type Storage2 = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const id = (value: unknown): string => assertContract<string>('ProtocolId', value);

/** The most recent confirmed exact open of this module version, from either confirmation path. */
export function latestExactOpen(records: ConfirmedExactOpen[], ref: DesignModuleVersionRef): OpenedDocument | undefined {
  const record = records.filter(value => value.moduleRef.moduleId === ref.moduleId && value.moduleRef.version === ref.version).at(-1);
  return record && { moduleRef: { ...ref }, openExecutionId: record.executionId, target: structuredClone(record.target), openedAt: record.confirmedAt };
}

/**
 * Binds the exactly opened document: snapshot it unmodified, then ask the service to prove open,
 * snapshot and archived content agree. Identities persist first, so a retry reuses both requests.
 */
export async function bindOpenedDocument(options: {
  api: ApiClient; storage: Storage2; key: string; opened: OpenedDocument;
  capture(target: TargetAddress, clientRequestId: string): Promise<CanvasDocumentActionReceipt>;
  check(): void;
}): Promise<DesignNativeModuleOrigin> {
  const { api, storage, key, opened, check } = options;
  let pending: PendingBind | undefined;
  try {
    const raw = storage.getItem(key);
    const stored = raw ? JSON.parse(raw) as Partial<PendingBind> : undefined;
    if (stored?.openExecutionId === opened.openExecutionId && stored.captureId && stored.bindId)
      pending = { ...opened, captureId: id(stored.captureId), bindId: id(stored.bindId), ...(stored.snapshot ? { snapshot: { executionId: id(stored.snapshot.executionId), snapshotRef: assertContract<ArtifactRef>('ArtifactRef', stored.snapshot.snapshotRef) } } : {}) };
  } catch { throw Error(nativeExactOpenModelText.bindingReadFailed); }
  const save = () => { try { storage.setItem(key, JSON.stringify(pending)); } catch { throw Error(nativeExactOpenModelText.bindingSaveFailed); } };
  if (!pending) { pending = { ...opened, captureId: crypto.randomUUID(), bindId: crypto.randomUUID() }; save(); }
  check();
  if (!pending.snapshot) {
    const captured = await options.capture(pending.target, pending.captureId);
    check();
    if (captured.action !== 'snapshot' || captured.artifactRefs.length !== 1) throw Error(nativeExactOpenModelText.snapshotIncomplete);
    pending.snapshot = { executionId: captured.executionId, snapshotRef: captured.artifactRefs[0]! };
    save();
  }
  const body: DesignNativeModuleRebind = { clientRequestId: pending.bindId, openExecutionId: pending.openExecutionId, snapshotExecutionId: pending.snapshot.executionId, snapshotRef: pending.snapshot.snapshotRef };
  const origin = await api.request<DesignNativeModuleOrigin>('rebindDesignNativeModule', { params: { id: opened.moduleRef.moduleId, version: String(opened.moduleRef.version) }, body });
  check();
  try { storage.removeItem(key); } catch { /* the bound origin is authoritative */ }
  return origin;
}
