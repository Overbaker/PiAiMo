// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { AimoDocuments, ObservedTarget, SnapshotOperation, HostContext, HostSnapshot, JsonValue, ScopeDocument } from '@aimo/host-api';
import { HOST_PAGE_ROOT } from '@aimo/host-api';
import { defineDoc, type JsonObject } from '@earendil-works/pi-durable';
import { CodemodeCalls, CodemodeStore } from './codemode/documents.js';
import type { PublishedSkillBundle } from './skills.js';

type Stored<T> = unknown extends T ? JsonValue
  : T extends null | boolean | number | string | undefined ? T
  : T extends (infer Item)[] ? Stored<Item>[]
  : { [Key in keyof T]: Stored<T[Key]> };

function conversationDoc<T extends JsonObject>(kind: string, initial: () => T) {
  return defineDoc<T>({ checkpointWhen: () => false, kind, version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial });
}

export const aimoDocuments = {
  'aimo.pair': defineDoc<Stored<AimoDocuments['aimo.pair']>>({ checkpointWhen: () => false,
    kind: 'aimo.pair', version: 1, scope: 'session', initial: () => ({ pairId: '', linkSeq: 0 }),
  }),
  'aimo.status': conversationDoc<Stored<AimoDocuments['aimo.status']>>('aimo.status', () => ({
    state: 'idle', runningExecutions: 0, stopRevision: 0, revision: 0,
  })),
  'aimo.receipts': conversationDoc<Stored<AimoDocuments['aimo.receipts']>>('aimo.receipts', () => ({ receipts: {} })),
  'aimo.execution_links': conversationDoc<Stored<AimoDocuments['aimo.execution_links']>>('aimo.execution_links', () => ({ links: {} })),
  'aimo.snapshot': conversationDoc<Stored<AimoDocuments['aimo.snapshot']>>('aimo.snapshot', () => ({
    snapshotId: '', contentHash: '', schemaVersion: 1, catalogs: [], completeness: 'partial',
  })),
  'aimo.created_targets': conversationDoc<Stored<AimoDocuments['aimo.created_targets']>>('aimo.created_targets', () => ({ targets: [] })),
  'aimo.unresolved': conversationDoc<Stored<AimoDocuments['aimo.unresolved']>>('aimo.unresolved', () => ({ executions: [] })),
  'aimo.codemode_calls': CodemodeCalls,
  'aimo.codemode_store': CodemodeStore,
} satisfies { [Key in keyof AimoDocuments]: { definition: { kind: Key | string } } };

export const IdentityDoc = conversationDoc<Stored<Omit<HostContext, 'signal'>>>('aimo.identity', () => ({
  tenant: '', principalId: '', projectId: '', conversationId: '',
}));

export interface PromptContextDocument {
  workspace: { projectName: string; cwd: string; formalSpecs: boolean };
  snapshotId: string;
  targets: ObservedTarget[];
  operationIndex: SnapshotOperation[];
  offlineDeviceIds: string[];
  snapshotPagePaths: string[];
  pageRoot: string;
  skillBundle?: PublishedSkillBundle;
}

export const PromptContextDoc = conversationDoc<Stored<PromptContextDocument>>('aimo.prompt_context', () => ({
  workspace: { projectName: '', cwd: '/project', formalSpecs: false },
  snapshotId: '', targets: [], operationIndex: [], offlineDeviceIds: [], snapshotPagePaths: [], pageRoot: '/aimo/host/context',
}));

export const ScopeDoc = conversationDoc<Stored<ScopeDocument>>('aimo.scope', () => ({ revision: 0, entries: [] }));

export function snapshotPromptContext(
  snapshot: HostSnapshot, workspace: PromptContextDocument['workspace'], skillBundle?: PublishedSkillBundle,
): PromptContextDocument {
  return {
    workspace, snapshotId: snapshot.document.snapshotId, targets: snapshot.targets,
    operationIndex: snapshot.operationIndex, offlineDeviceIds: snapshot.offlineDeviceIds,
    snapshotPagePaths: snapshot.pages.map(page => page.path), pageRoot: HOST_PAGE_ROOT,
    ...(skillBundle ? { skillBundle } : {}),
  };
}
