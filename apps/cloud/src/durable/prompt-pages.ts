// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { Harness, ConversationId } from '@aimo/durable-host';
import type { SnapshotPage } from '@aimo/host-api';
import { CREATED_TARGETS_PATH } from '@aimo/host-api';
import { IdentityDoc, PromptContextDoc, ScopeDoc, aimoDocuments, renderCoreSections } from '@aimo/ext-aimo-core';
import type { ManagedBundle } from '../records.js';
import { publishedSkillBundle } from './skill-index.js';

export interface PreparedConversationPrompt {
  snapshotId: string;
  formalSpecs: boolean;
  pages: SnapshotPage[];
}

export async function prepareConversationPrompt(harness: Harness, id: ConversationId, bundle: ManagedBundle,
  commitContext: Parameters<Harness['commit']>[1]): Promise<PreparedConversationPrompt> {
  const published = publishedSkillBundle(bundle);
  const documents = await harness.commit(async tx => {
    const context = await tx.doc(PromptContextDoc, id);
    if (context.skillBundle?.bundleHash !== published.bundleHash) context.skillBundle = published;
    const documents = {
      context,
      identity: await tx.doc(IdentityDoc, id),
      snapshot: await tx.doc(aimoDocuments['aimo.snapshot'], id),
      createdTargets: await tx.doc(aimoDocuments['aimo.created_targets'], id),
      scope: await tx.doc(ScopeDoc, id),
      unresolved: await tx.doc(aimoDocuments['aimo.unresolved'], id),
    };
    return JSON.parse(JSON.stringify(documents)) as typeof documents;
  }, commitContext);
  return { snapshotId: documents.snapshot.snapshotId, formalSpecs: documents.context.workspace.formalSpecs,
    pages: [...renderCoreSections(documents).flatMap(section => section.pages),
      { path: CREATED_TARGETS_PATH, content: JSON.stringify(documents.createdTargets) }] };
}
