// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
export { startDurableHost, MissingTaskDefinitions } from './bootstrap.js';
export type { DurableHost, DurableHostOptions } from './bootstrap.js';
export { buildModels, validateModels, parseModelRoles, modelRoles, shippedModelRoles } from './models.js';
export type { AimoModelDefinition, AimoModelsConfig, BuildModelsOptions, DurableModels, ModelRole, ModelRolesConfig, ModelRoleConfig, ModelResolution, ResolvedModelRole, ModelRoleHealth } from './models.js';
export { acquireOwnerLock } from './owner-lock.js';
export type { OwnerLock, OwnerLockOptions } from './owner-lock.js';
export { PairDoc, readPair, advancePair, adoptPair, comparePair } from './pair.js';
export type { PairCheckpoint } from './pair.js';
export { durableSettings } from './settings.js';
export { openDurableStorage, guardedCommitContext } from './storage.js';
export type { DurableStorage, DurableStoragePragmas } from './storage.js';
export * from './composition/index.js';
export * from './environment/index.js';

export * from './runtime/index.js';
export type { Harness, ConversationId, EntryRecord, JsonObject, ConversationInit, TaskId, EntryId, Tx } from '@earendil-works/pi-durable';
export type { ExecutionEnv } from '@earendil-works/pi-durable/env';
export { CodingTools } from '@earendil-works/pi-durable/tools';

export * from './projection/projector.js';
export * from './projection/projector-events.js';
export * from './projection/projector-store.js';

export { FileModelCredentials } from './credentials.js';

export { gateWorkerSupervisor, guardWorkerHost, workerServices, WorkerTaskProjection } from './workers.js';
export type { WorkerHostOptions, WorkerTaskView } from './workers.js';

export { WorkflowTaskRuntime } from './design-workflows.js';
export type { WorkflowRuntimePort } from './design-workflows.js';

// Cloud background domain jobs register through the Durable host boundary.
export { defineDoc, defineExtension, defineTask } from '@earendil-works/pi-durable';
export { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
export type { Context } from '@earendil-works/chord';
