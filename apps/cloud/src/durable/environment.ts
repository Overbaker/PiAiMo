// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { mkdirSync, promises as files, writeFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createConversationEnvironment, type ConversationContainerRunner } from '@aimo/durable-host';
import type { HostContext } from '@aimo/host-api';
import { HOST_PAGE_ROOT } from '@aimo/host-api';
import type { CloudServices } from '../services/index.js';
import type { HostAuthority } from '../host/authorization.js';
import type { ConversationSnapshotService } from '../host/snapshot-service.js';
import { unwrapHost } from './conversations.js';
import { captureCommitFence, commitAfterAwait, type CommitFence } from '../host/commit-after-await.js';
import { repairReadonlyTree } from './readonly-tree.js';
import type { ManagedBundle } from '../records.js';
import type { PreparedConversationPrompt } from './prompt-pages.js';

export function cloudConversationEnvironment(sessions: CloudServices, dataDirectory: string,
  authority: HostAuthority, snapshot: ConversationSnapshotService, runner: ConversationContainerRunner,
  preparePrompt: (context: HostContext, bundle: ManagedBundle) => Promise<PreparedConversationPrompt>) {
  const bundles = new Map<string, Promise<void>>();
  const installBundle = (bundle: ManagedBundle, directory: string, formalSpecs: boolean, fence: CommitFence): Promise<void> => {
    let pending = bundles.get(directory);
    if (!pending) {
      const contentHash = bundle.manifest.contentHash;
      const pages = Object.entries(bundle.contents).filter(([name]) => formalSpecs || !/openspec/i.test(name))
        .map(([name, content]) => {
          if (name.startsWith('/') || name.split('/').some(part => part === '..')) throw new Error('Invalid skill page path.');
          return { path: join(directory, name), content };
        });
      pending = (async () => {
        const marker = join(directory, '.bundle-ready');
        try { await files.access(marker); return; }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
        unwrapHost(commitAfterAwait(fence, () => {
          mkdirSync(directory, { recursive: true, mode: 0o755 });
          for (const page of pages) {
            mkdirSync(dirname(page.path), { recursive: true, mode: 0o755 });
            writeFileSync(page.path, page.content, { mode: 0o644 });
          }
          writeFileSync(marker, contentHash, { mode: 0o644 });
        }));
      })();
      bundles.set(directory, pending);
      void pending.catch(() => { bundles.delete(directory); });
    }
    return pending;
  };
  return async (context: HostContext) => {
    const fence = captureCommitFence(context, authority);
    const access = authority.authorize(context);
    if (!access.ok) throw new Error(access.error.message);
    const bundle = sessions.bundle;
    const prepared = await preparePrompt(context, bundle);
    const { snapshotId, formalSpecs } = prepared;
    const worker = (context as HostContext & { workerTaskId?: string }).workerTaskId;
    const pages = worker ? [] : unwrapHost(await snapshot.pages(context, snapshotId));
    const base = join(dataDirectory, 'durable-context', context.conversationId, ...(worker ? ['workers', worker] : []));
    const hostDirectory = join(base, 'host', snapshotId);
    const pagesDirectory = join(base, 'conversation');
    const skillsDirectory = join(dataDirectory, 'durable-skills', bundle.manifest.contentHash.replace(/^sha256:/, ''), formalSpecs ? 'formal' : 'design');
    await unwrapHost(commitAfterAwait(fence, () => Promise.all([mkdir(hostDirectory, { recursive: true, mode: 0o755 }), mkdir(pagesDirectory, { recursive: true, mode: 0o755 }), installBundle(bundle, skillsDirectory, formalSpecs, fence)])));
    for (const page of [...pages, ...prepared.pages]) {
      const root = page.path.startsWith('/aimo/conversation/') ? pagesDirectory : hostDirectory;
      const relative = page.path.startsWith('/aimo/conversation/') ? page.path.slice('/aimo/conversation/'.length)
        : page.path.replace(/^\/aimo\/host\/[^/]+\//, '');
      if (relative.startsWith('/') || relative.split('/').some(part => part === '..')) throw new Error('Invalid snapshot page path.');
      const path = join(root, relative);
      await unwrapHost(commitAfterAwait(fence, () => mkdir(dirname(path), { recursive: true, mode: 0o755 })));
      // Pages built before the stable mount name their snapshot-specific root; the model reads them under the current one.
      const content = root === hostDirectory ? page.content.replaceAll(`/aimo/host/${snapshotId}/`, `${HOST_PAGE_ROOT}/`) : page.content;
      await unwrapHost(commitAfterAwait(fence, () => writeFile(path, content, { mode: 0o644 })));
    }
    unwrapHost(commitAfterAwait(fence, () => {
      for (const directory of [hostDirectory, pagesDirectory, skillsDirectory]) repairReadonlyTree(directory);
    }));
    return unwrapHost(commitAfterAwait(fence, () => createConversationEnvironment({ conversationId: context.conversationId,
      projectDirectory: join(dataDirectory, 'projects', context.projectId), scratchDirectory: join(base, 'scratch'),
      skills: { bundleHash: bundle.manifest.contentHash.replace(/^sha256:/, ''), directory: skillsDirectory },
      host: { snapshotId, directory: hostDirectory }, conversationPages: { directory: pagesDirectory } }, runner)));
  };
}
