// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { Type } from '@aimo/host-api';
import type { CodemodeTool } from '@earendil-works/pi-codemode';
import { renderDeclarations } from '@earendil-works/pi-codemode';
import { OperationArgumentsSchema, OperationTargetSchema } from '../exposure/index.js';

export const OperationSelectionSchema = Type.Object({
  operationId: Type.String({ minLength: 1 }), target: OperationTargetSchema, args: OperationArgumentsSchema,
}, { additionalProperties: false });
export const OperationSearchSchema = Type.Object({ query: Type.String(), limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 20 })) }, { additionalProperties: false });

export const operationsGlobals: CodemodeTool[] = [
  { name: 'aimo_operations.search', spread: true,
    description: 'Search the committed catalog only, at most 20 results. Keep the returned target binding for call; declarations describe parameters and receipt results.',
    signature: '(query: string, limit?: number): Promise<Array<{ operationId: string; declaration: string; schemaRef: string; targets: Array<{ targetRef: string; profileKey: string; catalogHash: string; hashSchemaVersion?: number; exposureVersion: number }> }>>',
    execute: () => { throw new Error('Declaration only'); } },
  { name: 'aimo_operations.call', spread: true,
    description: 'Call with an exact target binding from search and normal operation arguments. Uses aimo_execute admission and returns its executionId. Stale bindings fail catalog_reload_required.',
    signature: '(operationId: string, target: { targetRef: string; profileKey: string; catalogHash: string; hashSchemaVersion?: number; exposureVersion: number }, args: { parameters?: Record<string, unknown>; expectedGeneration?: number; afterReceipt?: string; managedOutput?: { name: string } }): Promise<{ executionId: string; identityKey: string; targetRef: string; status: "admitted" | "existing" }>',
    execute: () => { throw new Error('Declaration only'); } },
];
export const operationsDeclarations = renderDeclarations({ globals: operationsGlobals })
  .replace('declare const aimo_operations: {', 'declare const aimo: { operations: {').replace(/};\s*$/, '} };');
export const operationsPrelude = 'const aimo = Object.freeze({ operations: aimo_operations });\n';
