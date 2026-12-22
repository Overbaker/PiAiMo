// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { Type, type HostApi, type HostContext } from '@aimo/host-api';
import { defineDoc, defineTool, type ToolRegistration } from '@earendil-works/pi-durable';
import { hostContext, toolResult } from '../host.js';
import { defaultExposure, OperationArgumentsSchema, OperationTargetSchema, operationInput, projectExposure, searchExposure } from './catalog.js';
import type { ExposureSettings, ExposedOperation, OperationArguments, OperationTarget } from './catalog.js';

export * from './catalog.js';
export const ExposureBindings = defineDoc<{ activated: string[]; selections: Record<string, { operationId: string; profileKey: string; catalogHash: string; hashSchemaVersion?: number; exposureVersion: number }> }>({ checkpointWhen: () => false,
  kind: 'aimo.exposure_bindings', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ activated: [], selections: {} }),
});
const selectionKey = (id: string, target: Omit<OperationTarget, 'targetRef'>) => JSON.stringify([id, target.profileKey, target.catalogHash, target.exposureVersion]);
export function deferredToolName(id: string, version: number): string {
  let hash = 0x6c62272e07bb014262b821756295c58dn;
  for (const character of JSON.stringify([id, version])) hash = BigInt.asUintN(128, (hash ^ BigInt(character.codePointAt(0)!)) * 0x1000000000000000000013bn);
  return `aimo_deferred_${hash.toString(16).padStart(32, '0')}`;
}
const SearchSchema = Type.Object({ query: Type.String(), limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 20 })) }, { additionalProperties: false });
const WrapperSchema = Type.Object({ target: OperationTargetSchema, args: OperationArgumentsSchema }, { additionalProperties: false });
class ExposureFailure extends Error {
  constructor(readonly code: string, message: string) { super(`${code}: ${message}`); }
}

export class OperationExposure {
  readonly settings: ExposureSettings;
  constructor(readonly host: HostApi, settings: ExposureSettings = defaultExposure) {
    if (!Number.isSafeInteger(settings.version) || settings.version < 1 || !Array.isArray(settings.deferred)
      || settings.deferred.some(id => typeof id !== 'string' || !/^.+\/.+\/.+\/.+@.+$/.test(id))
      || new Set(settings.deferred).size !== settings.deferred.length) throw new Error('Invalid operation exposure settings');
    this.settings = { version: settings.version, deferred: [...settings.deferred] };
    if (new Set(this.settings.deferred.map(id => deferredToolName(id, settings.version))).size !== this.settings.deferred.length) throw new Error('Deferred tool name collision');
  }

  async projection(bound: HostContext): Promise<ExposedOperation[]> {
    const snapshot = await this.host.snapshot.read(bound);
    if (!snapshot.ok) throw new ExposureFailure(snapshot.error.code, snapshot.error.message);
    return projectExposure(snapshot.value, this.settings);
  }

  async search(bound: HostContext, query: string, limit = 20, deferred = false): Promise<ExposedOperation[]> {
    return searchExposure(await this.projection(bound), query, limit, deferred);
  }

  async input(bound: HostContext, id: string, target: OperationTarget, args: OperationArguments) {
    const snapshot = await this.host.snapshot.read(bound);
    if (!snapshot.ok) throw new ExposureFailure(snapshot.error.code, snapshot.error.message);
    const input = operationInput(projectExposure(snapshot.value, this.settings), id, target, args);
    const observed = snapshot.value.targets.find(observed => observed.targetRef === target.targetRef);
    if (observed && observed.profileKey !== target.profileKey) throw new Error('catalog_reload_required: target has a different catalog');
    return input;
  }

  tools(execute: ToolRegistration): ToolRegistration[] {
    if (!this.settings.deferred.length) return [];
    const wrappers = this.settings.deferred.map(id => defineTool({
      name: deferredToolName(id, this.settings.version), description: `Call ${id}. Pass the exact target binding returned by aimo_operations and the operation arguments. Uses aimo_execute admission.`,
      replay: 'safe', parameters: WrapperSchema,
      execute: async ({ target, args }, api, context) => {
        const bound = await hostContext(api, context);
        if (!bound.ok) return toolResult(bound);
        const bindings = await api.snapshot(ExposureBindings, api.conversationId, context);
        if (!bindings?.selections[selectionKey(id, target)]) return toolResult({ ok: false, error: {
          code: 'catalog_reload_required', message: 'Deferred selection is missing; search aimo_operations again.',
        } });
        let input: Awaited<ReturnType<OperationExposure['input']>>;
        try { input = await this.input(bound.value, id, target, args); }
        catch (error) { return exposureError(error); }
        await api.memo('aimo.operation_catalog', { operationId: id, catalogHash: target.catalogHash, hashSchemaVersion: target.hashSchemaVersion ?? 1 }, context);
        return execute.execute(input, api, context);
      },
    }));
    const search = defineTool({
      name: 'aimo_operations', description: 'Search opt-in deferred operations in the committed catalog (limit at most 20), returning typed declarations and catalog/version-bound targets. Activates their wrappers. Other operations use aimo.operations in codemode.',
      replay: 'safe', parameters: SearchSchema,
      execute: async ({ query, limit }, api, context) => {
        const bound = await hostContext(api, context);
        if (!bound.ok) return toolResult(bound);
        try {
          const operations = await this.search(bound.value, query, limit, true);
          await api.commit(async tx => {
            const bindings = await tx.doc(ExposureBindings, api.conversationId);
            for (const operation of operations) bindings.selections[selectionKey(operation.operationId, operation)] = {
              operationId: operation.operationId, profileKey: operation.profileKey, catalogHash: operation.catalogHash, hashSchemaVersion: operation.hashSchemaVersion ?? 1, exposureVersion: operation.exposureVersion,
            };
            bindings.activated = [...new Set([...bindings.activated, ...operations.map(operation => deferredToolName(operation.operationId, this.settings.version))])];
          }, context);
          const results = operations.map(operation => ({ ...operation, toolName: deferredToolName(operation.operationId, this.settings.version) }));
          return { ...toolResult({ ok: true, value: results }), control: { addTools: [...new Set(results.map(operation => operation.toolName))] } };
        } catch (error) { return exposureError(error); }
      },
    });
    return [search, ...wrappers];
  }
}

function exposureError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  const code = error instanceof ExposureFailure ? error.code : message.startsWith('schema_invalid:') ? 'schema_invalid' : 'catalog_reload_required';
  return toolResult({ ok: false, error: { code, message } });
}
