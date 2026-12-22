// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
export const dockerFileServer = String.raw`
import { NodeExecutionEnv } from '/aimo/runtime/env/node.js';
import { createInterface } from 'node:readline';
import { realpath } from 'node:fs/promises';
import { dirname, basename, join } from 'node:path';
const env = new NodeExecutionEnv({ cwd: '/project' });
const context = { abortSignal: undefined };
const handles = new Map();
const output = value => process.stdout.write(JSON.stringify(value, (_key, item) =>
  item instanceof Error ? { code: item.code ?? 'unknown', message: item.message, path: item.path }
    : item instanceof Uint8Array ? { bytes: Buffer.from(item).toString('base64') } : item) + '\n');
const methods = new Set(['readTextFile','readTextLines','readBinaryFile','openTextLineReader','openBinaryReader',
  'writeFile','appendFile','truncateFile','flushFile','renameFile','fileInfo','listDir','openDirReader',
  'canonicalPath','exists','createDir','remove','createTempDir','createTempFile','watch']);
async function canonical(path, follow) {
  try { return await realpath(path); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const parent = dirname(path);
  if (parent === path) return path;
  return join(await canonical(parent, true), basename(path));
}
try {
  for await (const line of createInterface({ input: process.stdin })) {
    const request = JSON.parse(line, (_key, item) => item?.bytes ? Buffer.from(item.bytes, 'base64') : item);
    try {
      if (request.method === 'resolvePath') {
        const [path, follow] = request.args;
        const canonicalPath = follow ? await canonical(path, true) : join(await canonical(dirname(path), true), basename(path));
        output({ id: request.id, result: { ok: true, value: { path, canonicalPath } } });
        continue;
      }
      let result;
      if (request.handle !== undefined) {
        const handle = handles.get(request.handle);
        if (!handle) throw new Error('File handle is closed');
        if (!['read','readLine','scanLines','info','next','close','stop'].includes(request.method)) throw new Error('Unknown handle operation');
        result = await handle[request.method](...request.args, context);
        if (request.method === 'close' || request.method === 'stop') handles.delete(request.handle);
      } else {
        if (!methods.has(request.method)) throw new Error('Unknown file operation');
        if (request.method === 'watch') {
          result = await env.watch(request.args[0], change => output({ watch: request.id, change }), context);
        } else result = await env[request.method](...request.args, context);
        if (result.ok && ['openBinaryReader','openTextLineReader','openDirReader','watch'].includes(request.method)) {
          handles.set(request.id, result.value);
          result = { ok: true, value: { handle: request.id, mode: result.value.mode } };
        }
      }
      output({ id: request.id, result: result ?? { ok: true, value: null } });
    } catch (error) {
      output({ id: request.id, result: { ok: false, error: { code: ({ ENOENT: 'not_found', EACCES: 'permission_denied', EPERM: 'permission_denied', ENOTDIR: 'not_directory' })[error.code] ?? error.code ?? 'unknown', message: error.message } } });
    }
  }
} finally {
  for (const handle of handles.values()) await (handle.stop ? handle.stop(context) : handle.close(context));
  await env.cleanup(context);
}
`;
