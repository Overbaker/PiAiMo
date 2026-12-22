// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CodingTools, type ExtensionPackage, type InstalledExtension, type RuntimeCompactionInput, type DurableModels } from '@aimo/durable-host';
import type { HostApi } from '@aimo/host-api';

export async function loadDurableExtension(entry: ExtensionPackage, host: HostApi, summarize?: ((input: RuntimeCompactionInput) => Promise<string>) & { role?: import('@aimo/durable-host').CompactionResolution }, roles?: DurableModels['roles']): Promise<InstalledExtension> {
  if (!/^@aimo\/ext-[a-z0-9-]+$/.test(entry.package)) throw new Error('Only installed AiMo extension packages may be loaded.');
  let directory = dirname(fileURLToPath(import.meta.resolve(entry.package)));
  let version: string | undefined;
  while (dirname(directory) !== directory) {
    const path = join(directory, 'package.json');
    if (existsSync(path)) {
      const manifest = JSON.parse(readFileSync(path, 'utf8')) as { name?: string; version?: string };
      if (manifest.name === entry.package) { version = manifest.version; break; }
    }
    directory = dirname(directory);
  }
  if (version !== entry.version) throw new Error(`Installed extension version differs from configured pin: ${entry.package}`);
  const loaded = await import(entry.package) as {
    manifest: InstalledExtension['manifest'];
    createRunStartObserver?: (host: HostApi) => NonNullable<InstalledExtension['onRunStart']>;
    documents?: InstalledExtension['documents'];
    extension?: InstalledExtension['extension'];
    createExtension?: (host: HostApi, options?: { modelRoles?: DurableModels['roles'] }) => InstalledExtension['extension'];
    createAimoCore?: (host: HostApi, options: { codingTools: NonNullable<typeof CodingTools.tools>; exposure?: ExtensionPackage['exposure']; summarize?: ((input: RuntimeCompactionInput) => Promise<string>) & { role?: import('@aimo/durable-host').CompactionResolution } }) => InstalledExtension['extension'];
  };
  const extension = entry.manifest.name === 'aimo-core' ? loaded.createAimoCore?.(host, { codingTools: CodingTools.tools!, ...(entry.exposure ? { exposure: entry.exposure } : {}), ...(summarize ? { summarize, compaction: { role: summarize.role } } : {}) })
    : entry.manifest.name === 'advisory-sidecar' || entry.manifest.name === 'aimo-experience' ? loaded.createExtension?.(host, { modelRoles: roles }) ?? loaded.extension
    : loaded.createExtension?.(host) ?? loaded.extension;
  if (!extension || !loaded.manifest) throw new Error(`Extension package has no host factory and manifest: ${entry.package}`);
  return { extension, manifest: loaded.manifest, ...(loaded.createRunStartObserver ? { onRunStart: loaded.createRunStartObserver(host) } : {}), ...(loaded.documents ? { documents: loaded.documents } : {}) };
}
