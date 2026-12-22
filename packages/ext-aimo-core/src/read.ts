// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { Type, type HostApi } from '@aimo/host-api';
import { defineTool, wrapTool, type Wrap, type ToolRegistration } from '@earendil-works/pi-durable';
import { completeCodemodeRead, CODEMODE_READ_MAX_BYTES } from './codemode/read.js';
import { hostContext, toolResult } from './host.js';

const readTarget = defineTool({
  name: 'read', description: 'Pi-native file reader.',
  parameters: Type.Object({ path: Type.String(), offset: Type.Optional(Type.Number()), limit: Type.Optional(Type.Number()) }),
  async execute() { throw new Error('The core profile must include Pi-native coding tools.'); },
});

function artifactPath(path: string): boolean {
  const parts: string[] = [];
  const candidates = path.replace(/\\/g, '/').split('/');
  for (const part of candidates) {
    if (!part || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
    if (parts[0] === 'aimo' && parts[1] === 'artifacts') return true;
  }
  return false;
}

export function artifactReadTool(host: HostApi, native: ToolRegistration, reader?: 'parent' | 'codemode'): ToolRegistration {
  const inner = reader === 'codemode';
  return {
    ...native,
    description: `${native.description} Use artifact readPath from execution receipts. Authorized /aimo/artifacts/<artifactId>/<version> paths (optional trailing slash or exact filename) return text or PNG/JPEG/GIF/WebP image content.${inner ? ` Without offset/limit, codemode returns complete UTF-8 text up to ${CODEMODE_READ_MAX_BYTES} bytes with no line limit; larger files are refused.` : ''}`,
    async execute(rawArgs, api, context) {
      const args = rawArgs as { path: string; offset?: number; limit?: number };
      let path = args.path;
      let artifact = path.startsWith('/') && artifactPath(path);
      if (!artifact && api.env) {
        const absolute = await api.env.absolutePath(path, context);
        if (absolute.ok) {
          path = absolute.value;
          artifact = artifactPath(path);
          if (!artifact) {
            const canonical = await api.env.canonicalPath(path, context);
            if (canonical.ok && artifactPath(canonical.value)) {
              path = canonical.value;
              artifact = true;
            }
          }
        }
      }
      if (!artifact) {
        if ((inner || (reader === undefined && /#\d+$/.test(api.callId))) && args.offset === undefined && args.limit === undefined) {
          return completeCodemodeRead(path, api, context, () => native.execute(args, api, context));
        }
        return native.execute(args, api, context);
      }
      const bound = await hostContext(api, context);
      if (!bound.ok) return toolResult(bound);
      const result = await host.artifacts.read(bound.value, {
        path, offset: args.offset, limit: args.limit, callId: api.callId,
        reader: reader ?? (/#\d+$/.test(api.callId) ? 'codemode' : 'parent'),
      });
      return result.ok ? { output: result.value.content, details: { artifactRef: result.value.artifactRef } } : toolResult(result);
    },
  };
}

export function artifactReadWrap(host: HostApi): Wrap {
  return wrapTool(readTarget, native => artifactReadTool(host, native) as typeof native);
}
