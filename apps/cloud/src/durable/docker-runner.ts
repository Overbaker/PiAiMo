// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { realpath, mkdir, stat } from 'node:fs/promises';
import { isAbsolute, relative, sep } from 'node:path';
import { DockerConversationRunner, dockerEnvironmentDirectory, type ConversationContainer, type ConversationMount, type DockerCommandOptions } from '@aimo/durable-host';
import { DockerProjectSandbox, type SandboxMount } from '../sandbox/docker.js';
import type { ProjectSandboxConfig } from '../sandbox/config.js';

export function durableCommandOptions(ceilingMs: number, options: DockerCommandOptions = {}) {
  const { fileService, ...command } = options;
  return { ...command, timeoutMs: fileService ? options.timeoutMs : Math.min(ceilingMs, options.timeoutMs ?? ceilingMs) };
}

export function configuredDurableRunner(config: ProjectSandboxConfig): DockerConversationRunner | undefined {
  if (!config.enabled) return undefined;
  const mounts = new Map<string, readonly SandboxMount[]>();
  const sandbox = new DockerProjectSandbox(config, { namespace: 'durable', mounts });
  return new DockerConversationRunner({
    check: () => sandbox.check(),
    async configure(container: ConversationContainer) {
      const canonical: ConversationMount[] = [];
      for (const mount of container.mounts) {
        if (!isAbsolute(mount.source) || /[,:\n\0]/.test(mount.source)) throw new Error('Invalid Durable sandbox mount source');
        if (!mount.readOnly) await mkdir(mount.source, { recursive: true });
        const source = await realpath(mount.source);
        if (!(await stat(source)).isDirectory()) throw new Error('Durable sandbox mounts must be directories');
        for (const previous of canonical) {
          const nested = (parent: string, child: string) => { const path = relative(parent, child); return path === '' || (!path.startsWith('..' + sep) && path !== '..' && !isAbsolute(path)); };
          if (nested(source, previous.source) || nested(previous.source, source)) throw new Error('Durable sandbox mounts must not overlap');
        }
        canonical.push({ ...mount, source });
      }
      const table = [...canonical, { source: dockerEnvironmentDirectory, target: '/aimo/runtime/env', readOnly: true }];
      if (JSON.stringify(mounts.get(container.id)) !== JSON.stringify(table)) {
        mounts.set(container.id, table);
        sandbox.invalidateMounts(container.id);
      }
      await sandbox.ensure(container.id);
    },
    beforeFileOperation: id => sandbox.checkUsage(id),
    exec: (id, argv, options) => sandbox.exec(id, argv, durableCommandOptions(config.execTimeoutMs, options)),
    close: async () => { await Promise.all([...mounts.keys()].map(id => sandbox.stop(id))); },
  });
}
