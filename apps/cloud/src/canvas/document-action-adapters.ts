// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { assertContract } from '@aimo/contracts';
import type { CanvasDocumentAction, CapabilityCatalog, InputBinding, OperationCall, TargetAddress, TargetList } from '@aimo/contracts';
import { saveAsCall } from '../document-save-operations.js';
import { GH_EXACT_OPEN, type NativeOpenPlan } from '../design-workflows/native-open.js';
import { fail } from '../store.js';
import { targetIdentity } from '../working-set.js';

type Selector = Extract<TargetAddress, { kind: 'host_selector' }>;
export type DocumentSelector = Extract<Selector, { scope: 'RhinoDocument' | 'GhDocument' }>;
export interface PreparedDocumentAction { executionTarget: TargetAddress; call: OperationCall }
export interface DocumentActionAdapter {
  targetKind: DocumentSelector['targetKind'];
  inputPattern: RegExp;
  managedSuffix: '.3dm' | '.gh';
  /** `catalog` is the device's observed capability catalog: save-as picks the merged save operation or, for an older plugin, the legacy one (host-integration 9.4). */
  prepare(action: CanvasDocumentAction['action'], request: CanvasDocumentAction, source: DocumentSelector, observed: TargetList, catalog?: CapabilityCatalog): PreparedDocumentAction;
}
const operation = (name: string, version: string, parameters: OperationCall['parameters']): OperationCall => ({ kind: 'operation', name, version, parameters });

/** Rhino native snapshot (AiMo.Rhino DocumentLifecycleOperations): read-only, generation-checked, one managed .3dm. */
export const RHINO_SNAPSHOT = { name: 'export_snapshot', version: '1.0.0', scope: 'RhinoDocument' } as const;
/** Host-scope GH open by a reported device path (AiMo.Grasshopper GhHostDocumentOperations), for a GH with no open definition. */
export const GH_HOST_PATH_OPEN = { name: 'gh_open_document_path', version: '1.0.0', scope: 'Host' } as const;

/**
 * Open a device-path resource from the Grasshopper host itself (design-workflow 8.4). A GhDocument target keeps the
 * existing document-scope `gh_open_document`; only when the host has no observed definition does the Host-scope
 * `gh_open_document_path` run. Host scope has no document lifetime: the host reports generation 1 for it, which the
 * mutating-operation check requires exactly.
 */
function prepareHostPathOpen(request: CanvasDocumentAction, source: Selector, observed: TargetList): PreparedDocumentAction {
  if (!request.resourceId || request.artifactRef) fail(400, 'document_action_shape', 'validation', 'Opening from the Grasshopper host requires one device-path file resource.');
  const document = observed.targets.find(entry => {
    const candidate = entry.target.kind === 'host_selector' ? entry.target : undefined;
    return entry.availability === 'Ready' && candidate?.targetKind === 'Grasshopper' && candidate.scope === 'GhDocument' && candidate.deviceId === source.deviceId && candidate.hostInstanceId === source.hostInstanceId;
  })?.target;
  if (document) return { executionTarget: structuredClone(document), call: operation('gh_open_document', '1.0.0', { Path: '' }) };
  return { executionTarget: request.target, call: { ...operation(GH_HOST_PATH_OPEN.name, GH_HOST_PATH_OPEN.version, { Path: '' }), expectedGeneration: 1 } };
}

const rhino: DocumentActionAdapter = {
  targetKind: 'Rhino', inputPattern: /\.3dm$/i, managedSuffix: '.3dm',
  prepare(action, request, _source, _observed, catalog) {
    // Read-only native copy to a managed output; the open document keeps its path and saved state.
    if (action === 'snapshot') return { executionTarget: request.target, call: operation(RHINO_SNAPSHOT.name, RHINO_SNAPSHOT.version, { Path: 'aimo-managed-output' }) };
    if (action === 'new') return { executionTarget: request.target, call: operation('new_document', '1.0.0', { TemplatePath: '' }) };
    if (action === 'open') return { executionTarget: request.target, call: operation('open_document', '1.0.0', { Path: '' }) };
    if (action === 'save_as') return { executionTarget: request.target, call: saveAsCall('Rhino', catalog, request.target) };
    fail(409, 'document_close_unavailable', 'capability', 'This Rhino host does not advertise a safe close operation. Close it in Rhino.');
  },
};

const grasshopper: DocumentActionAdapter = {
  targetKind: 'Grasshopper', inputPattern: /\.(?:gh|ghx)$/i, managedSuffix: '.gh',
  prepare(action, request, source, observed, catalog) {
    if (action === 'snapshot') return { executionTarget: request.target, call: operation('gh_export_snapshot', '1.0.0', { Path: 'aimo-managed-output' }) };
    const ghSource = source as Extract<DocumentSelector, { targetKind: 'Grasshopper' }>;
    if (action === 'new') return { executionTarget: assertContract<TargetAddress>('TargetAddress', { kind: 'host_selector', deviceId: request.target.deviceId, hostInstanceId: ghSource.hostInstanceId, targetKind: 'Grasshopper', scope: 'Host', ...(ghSource.rhinoDocumentId ? { rhinoDocumentId: ghSource.rhinoDocumentId } : {}) }), call: operation('gh_create_document', '1.1.0', {}) };
    if (action === 'open' && (source as Selector).scope === 'Host') return prepareHostPathOpen(request, source as Selector, observed);
    if (action === 'open') return { executionTarget: request.target, call: operation('gh_open_document', '1.0.0', { Path: '' }) };
    if (action === 'save_as') return { executionTarget: request.target, call: saveAsCall('Grasshopper', catalog, request.target) };
    const alternate = observed.targets.find(entry => {
      const candidate = entry.target.kind === 'host_selector' ? entry.target : undefined;
      return entry.availability === 'Ready' && candidate?.targetKind === 'Grasshopper' && candidate.scope === 'GhDocument'
        && candidate.hostInstanceId === source.hostInstanceId && targetIdentity(entry.target) !== targetIdentity(request.target);
    })?.target;
    if (!alternate) fail(409, 'document_close_executor_required', 'capability', 'Grasshopper requires another open definition in this host to close the selected one safely.');
    return { executionTarget: alternate, call: operation('gh_close_document', '1.0.0', { DocumentId: ghSource.documentId }) };
  },
};

/** Canvas and execution code consume this registry; future host families add an adapter instead of branching the workspace UI. */
export const documentActionAdapters: ReadonlyMap<string, DocumentActionAdapter> = new Map([[rhino.targetKind, rhino], [grasshopper.targetKind, grasshopper]]);
export function documentActionAdapter(source: DocumentSelector): DocumentActionAdapter {
  const adapter = documentActionAdapters.get(source.targetKind);
  if (!adapter) fail(409, 'document_adapter_unavailable', 'capability', `No document lifecycle adapter is registered for ${source.targetKind}.`);
  return adapter;
}

/**
 * Exact open of a pinned GH module version (design-workflow 3.5). The call and its single `/Path` binding come
 * verbatim from `NativeModuleOpens.plan()`: the host checks SHA-256/length against the pinned bytes, refuses
 * missing plugins and never solves, saves or focuses. It runs on the observed Grasshopper Host target of the
 * selected document's process, never on a guessed host. `CanvasDocumentActions` reaches it through the
 * canonical `open_exact` action with `moduleRef`, then verifies the receipt with `verifyNativeOpen`.
 */
export interface PreparedExactOpen extends PreparedDocumentAction { inputBindings: InputBinding[]; moduleRef: NativeOpenPlan['moduleRef'] }
export function prepareExactOpen(plan: NativeOpenPlan, source: Selector, observed: TargetList): PreparedExactOpen {
  if (source.targetKind !== 'Grasshopper') fail(409, 'document_exact_open_unavailable', 'capability', 'Only a Grasshopper host can open an exact definition version.');
  const call = plan.call, binding = plan.inputBindings;
  if (call.name !== GH_EXACT_OPEN.name || call.version !== GH_EXACT_OPEN.version || plan.target.targetKind !== 'Grasshopper' || plan.target.scope !== GH_EXACT_OPEN.scope
    || binding.length !== 1 || binding[0]!.slot.kind !== 'parameter' || binding[0]!.slot.pointer !== GH_EXACT_OPEN.pointer || binding[0]!.slot.stepIndex !== undefined || call.parameters.Path !== '')
    fail(409, 'native_open_operation_invalid', 'validation', 'Expected the exact, hash-pinned open planned for this module version.');
  const host = observed.targets.find(entry => entry.availability === 'Ready' && entry.target.kind === 'host_selector' && entry.target.deviceId === source.deviceId
    && entry.target.targetKind === 'Grasshopper' && entry.target.scope === 'Host' && entry.target.hostInstanceId === source.hostInstanceId)?.target;
  if (!host) fail(409, 'document_target_stale', 'conflict', 'The selected Grasshopper host is no longer observed as ready.');
  return { executionTarget: structuredClone(host), call: structuredClone(call), inputBindings: structuredClone(binding), moduleRef: structuredClone(plan.moduleRef) };
}

/** Static sequence parameters: capture labels can only be bound after this read completes. */
export function viewCaptureRead(catalog?: CapabilityCatalog): import('@aimo/contracts').SequenceCall {
  const screenBoxes = catalog?.operations.some(operation => operation.name === 'get_selected_objects_info' && operation.version === '1.2.0' && operation.targetKind === 'Rhino' && operation.scope === 'RhinoDocument');
  return { kind: 'sequence', onFailure: 'Abort', steps: [operation('get_display_state', '1.0.0', {}), operation('get_selected_objects_info', screenBoxes ? '1.2.0' : '1.1.0', { IncludeLights: false, ...(screenBoxes ? { IncludeScreenBoxes: true } : {}), Page: { Offset: 0, Limit: 1000 } })] };
}
export function viewCaptureCall(viewportName: string, ids: string[], catalog?: CapabilityCatalog): import('@aimo/contracts').SequenceCall {
  return { kind: 'sequence', onFailure: 'Abort', steps: [operation('capture_viewport', '1.1.0', { ViewName: viewportName, AnnotateIds: ids.slice(0, 50), FitSelection: false, ZoomExtents: false }), ...viewCaptureRead(catalog).steps] };
}
export function viewRestoreQuery(ids: string[]): OperationCall {
  // get_objects_info rejects the whole batch when one object was deleted. query_objects intersects Ids.
  return operation('query_objects', '1.1.0', { Ids: ids, Page: { Offset: 0, Limit: 1000 } });
}
export function viewRestoreCall(record: import('@aimo/contracts').ViewCaptureRecord, ids: string[], selectionOnly = false): import('@aimo/contracts').SequenceCall {
  if (selectionOnly) return { kind: 'sequence', onFailure: 'Abort', steps: [operation('select_objects', '1.1.0', { Ids: ids, Replace: true })] };
  const point = (value: { x: number; y: number; z: number }) => ({ X: value.x, Y: value.y, Z: value.z });
  return { kind: 'sequence', onFailure: 'Abort', steps: [operation('prepare_viewport', '1.0.0', {
    ...(record.viewportId ? { ViewportId: record.viewportId } : { ViewName: record.viewportName }),
    ...(record.displayMode.id ? { DisplayModeId: record.displayMode.id } : { DisplayMode: record.displayMode.name }), Projection: record.projection,
    ...(record.camera.lensLengthMillimeters !== undefined ? { LensLengthMillimeters: record.camera.lensLengthMillimeters } : {}),
    CameraLocation: point(record.camera.location), CameraTarget: point(record.camera.target), CameraUp: point(record.camera.up),
  }), operation('select_objects', '1.1.0', { Ids: ids, Replace: true })] };
}
