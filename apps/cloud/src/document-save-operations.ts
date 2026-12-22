// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { CapabilityCatalog, OperationCall, TargetAddress } from '@aimo/contracts';
import { findExecutionOperation } from './execution-tools.js';
export { managedOutputError, managedOutputPolicy } from './managed-output-policy.js';

/**
 * Document save identities (host-integration 9.4). Each host has ONE save operation with an optional `Path`:
 * omitted/empty = save in place, a path = save-as. Remote callers never send a device path: a save-as always carries
 * `Path = 'aimo-managed-output'` and a `managedOutput`, and the Connector binds a newly allocated output file.
 *
 * Plugins installed before 9.4 still advertise the separate `save_document_as` / `gh_save_document_as@1.0.0`. The
 * Cloud keeps accepting those names for the upgrade window: a save-as is sent to whichever of the two the device's
 * observed catalog advertises, preferring the merged operation.
 */
export const DOCUMENT_SAVE = {
  Rhino: { name: 'save_document', version: '1.1.0', suffix: '.3dm', legacySaveAs: { name: 'save_document_as', version: '1.0.0' } },
  Grasshopper: { name: 'gh_save_document', version: '1.1.0', suffix: '.gh', legacySaveAs: { name: 'gh_save_document_as', version: '1.0.0' } },
} as const;
export type DocumentSaveHost = keyof typeof DOCUMENT_SAVE;
export const MANAGED_OUTPUT_PATH = 'aimo-managed-output';

type OperationStep = Pick<OperationCall, 'name' | 'version' | 'parameters'>;

/**
 * The managed output suffix a save call writes, or undefined when the call is not a save-as: a legacy save-as always
 * is; the merged save operation is one only when it names a Path (an in-place save writes the document's own file).
 */
export function managedSaveSuffix(call: OperationStep): '.3dm' | '.gh' | undefined {
  for (const save of Object.values(DOCUMENT_SAVE)) {
    if (call.name === save.legacySaveAs.name && call.version === save.legacySaveAs.version) return save.suffix;
    if (call.name === save.name && call.version === save.version) {
      const path = (call.parameters as Record<string, unknown> | undefined)?.Path;
      return typeof path === 'string' && path.length > 0 ? save.suffix : undefined;
    }
  }
  return undefined;
}

/** A save-as call for the selected document: the merged operation when the host advertises it, else the legacy one. */
export function saveAsCall(host: DocumentSaveHost, catalog: CapabilityCatalog | undefined, target: TargetAddress): OperationCall {
  const save = DOCUMENT_SAVE[host];
  const advertised = (name: string, version: string): boolean => {
    try { return !!catalog && !!findExecutionOperation(catalog, target, name, version); } catch { return false; }
  };
  // Only an older plugin that advertises the legacy save-as (and not the merged save) gets the legacy call; otherwise the
  // merged call, so a host with neither is refused naming the current operation.
  const chosen = !advertised(save.name, save.version) && advertised(save.legacySaveAs.name, save.legacySaveAs.version) ? save.legacySaveAs : save;
  return { kind: 'operation', name: chosen.name, version: chosen.version, parameters: { Path: MANAGED_OUTPUT_PATH } };
}
