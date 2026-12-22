// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { HostApi } from '@aimo/host-api';
import { defineExtension, type Extension, type ToolRegistration } from '@earendil-works/pi-durable';
import { createCodemodeTool } from './codemode/index.js';
import { hostContext } from './host.js';
import { createCompactionHook, type CompactionHookOptions, type CompactionSummaryInput } from './compaction.js';
import { artifactReadTool, artifactReadWrap } from './read.js';
import { coreSections } from './sections.js';
import { coreTools } from './tools/index.js';
import { OperationExposure, type ExposureSettings } from './exposure/index.js';

export const manifest = { name: 'aimo-core', version: '0.1.0', order: 0 } as const;

export interface AimoCoreOptions {
  /** Pi-native read, write, edit and bash registrations, supplied by the host that installs the coding tools. */
  readonly codingTools: readonly ToolRegistration[];
  readonly summarize?: (input: CompactionSummaryInput) => Promise<string>;
  readonly compaction?: CompactionHookOptions;
  readonly exposure?: ExposureSettings;
}

export function createAimoCore(host: HostApi, options: AimoCoreOptions): Extension {
  const tools = coreTools(host);
  const exposure = new OperationExposure(host, options.exposure);
  const codemode = createCodemodeTool(host, {
    exposure,
    registrations: [...options.codingTools.map(tool => tool.name === 'read' ? artifactReadTool(host, tool, 'codemode') : tool), ...tools],
    async hostContext(api, context) {
      const bound = await hostContext(api, context);
      if (!bound.ok) throw new Error(bound.error.message);
      return bound.value;
    },
    async identityKey(context, identity, input) {
      const prepared = await host.admission.prepare(context, identity, input);
      if (!prepared.ok) throw new Error(prepared.error.message);
      return prepared.value.identityKey;
    },
  });
  return defineExtension({ name: manifest.name, tools: [...tools, codemode, ...exposure.tools(tools.find(tool => tool.name === 'aimo_execute')!)], sections: coreSections(), ...(options.summarize ? { hooks: [createCompactionHook(options.summarize, options.compaction)] } : {}), wraps: [artifactReadWrap(host)] });
}

export { createCodemodeTool, CodemodeCalls, CodemodeStore } from './codemode/index.js';
export type { InnerToolSet } from './codemode/index.js';

export * from './documents.js';
export * from './sections.js';
export * from './skills.js';
export * from './compaction.js';
export * from './exposure/index.js';
export type { CoreCanvasPort } from './tools/canvas.js';
