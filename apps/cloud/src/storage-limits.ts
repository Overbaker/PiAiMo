// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/** Deployment-only admission limits; absent values use the service's declared defaults. */
export function readStorageLimits(environment: NodeJS.ProcessEnv): { maxDatabaseBytes?: number; maxVolumeBytes?: number; maxStorageBytes?: number; maxFileBytes?: number; retainedEvents?: number } {
  const limits: Record<string, number> = {};
  for (const [variable, property] of [
    ['AIMO_MAX_DATABASE_BYTES', 'maxDatabaseBytes'], ['AIMO_MAX_VOLUME_BYTES', 'maxVolumeBytes'],
    ['AIMO_MAX_ARTIFACT_BYTES', 'maxStorageBytes'], ['AIMO_MAX_FILE_BYTES', 'maxFileBytes'],
    ['AIMO_RETAINED_EVENTS', 'retainedEvents'],
  ] as const) {
    const value = environment[variable]?.trim();
    if (!value) continue;
    if (!/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error(variable + ' must be a positive safe integer.');
    limits[property] = Number(value);
  }
  return limits;
}

/**
 * Declared Cloud storage (H7, task 5.7): the defaults applied when the deployment sets no limit,
 * and what happens at each bound. Reaching a bound refuses new work; retention removes replayable
 * content only. Request identities, run/execution records and artifact metadata are never deleted
 * to make room, so an old key can never be admitted again as a new task.
 */
export const cloudStorageDeclaration = Object.freeze({
  database: Object.freeze({ variable: 'AIMO_MAX_DATABASE_BYTES', defaultBytes: 512 * 1024 * 1024, onLimit: 'storage_capacity (507): new admission refused; SQLITE_FULL rolls the whole transaction back' }),
  volume: Object.freeze({ variable: 'AIMO_MAX_VOLUME_BYTES', defaultBytes: 4 * 1024 * 1024 * 1024, onLimit: 'storage_capacity (507): transcripts, artifacts and orphan files are all charged' }),
  artifacts: Object.freeze({ variable: 'AIMO_MAX_ARTIFACT_BYTES', defaultBytes: 2 * 1024 * 1024 * 1024, onLimit: 'artifact_capacity (507): no file or deduplication record is deleted' }),
  file: Object.freeze({ variable: 'AIMO_MAX_FILE_BYTES', defaultBytes: 128 * 1024 * 1024, onLimit: 'artifact_too_large (413) before and during transfer' }),
  events: Object.freeze({ variable: 'AIMO_RETAINED_EVENTS', defaultPerConversation: 20_000, retention: 'older events are trimmed; a cursor before the window receives resync_required and a fresh snapshot' }),
  identities: Object.freeze({ retention: 'never deleted: clientRequestId, run, execution, upload completion and their tombstones survive restart and content cleanup' }),
  volumeIdentity: Object.freeze({ onMissing: 'the store refuses to start or admit; an empty volume is never adopted in place of an initialized one', onCorrupt: 'integrity and identity checks fail closed' }),
});
