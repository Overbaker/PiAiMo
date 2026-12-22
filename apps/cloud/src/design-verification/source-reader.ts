// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { SANDBOX_NODE, SANDBOX_PROJECT_ROOT } from '../sandbox/contract.js';
import type { ProjectFolders } from '../workspace/project-files-http.js';
import { fail } from '../store.js';

export interface DesignSourceFile { path: string; content: string }
/** One bounded consistent read, wholly inside the existing project sandbox. No shell or host path resolution. */
export const DESIGN_SOURCE_SCRIPT = String.raw`
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const root = fs.realpathSync(process.argv[1]), direction = process.argv[2];
const within = p => p === root || p.startsWith(root + path.sep);
function scan() {
  const files = []; let bytes = 0;
  function visit(relative) {
    const candidate = path.join(root, relative);
    if (!fs.existsSync(candidate)) return;
    const real = fs.realpathSync(candidate);
    if (!within(real) || fs.lstatSync(candidate).isSymbolicLink()) throw Error('unsafe_source');
    if (fs.statSync(real).isDirectory()) {
      for (const name of fs.readdirSync(real).sort()) visit(path.posix.join(relative, name));
      return;
    }
    if (!relative.endsWith('/spec.md')) return;
    const fd = fs.openSync(real, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.size > 1048576 || files.length >= 500) throw Error('source_limit');
      const buffer = Buffer.alloc(1048577); let length = 0, n;
      while (length < buffer.length && (n = fs.readSync(fd, buffer, length, buffer.length-length, null)) > 0) length += n;
      bytes += length;
      if (length > 1048576 || bytes > 5242880) throw Error('source_limit');
      files.push({path:relative,content:new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,length))});
    } finally { fs.closeSync(fd); }
  }
  visit('openspec/specs');
  if (direction) visit('openspec/changes/' + direction + '/specs');
  return files;
}
try {
  if (direction && !fs.existsSync(path.join(root, 'openspec/changes', direction))) throw Error('direction_missing');
  const first=scan(), second=scan();
  const digest=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
  if(digest(first)!==digest(second)) throw Error('source_changed');
  process.stdout.write(JSON.stringify({files:first}));
} catch(e) { process.stderr.write(String(e.message)); process.exitCode=3; }
`;

export async function loadDesignSources(folders: ProjectFolders | undefined, projectId: string, directionId?: string): Promise<DesignSourceFile[]> {
  if (!folders) fail(503, 'design_basis_unavailable', 'capability', 'Project workspace is not configured.');
  if (directionId !== undefined && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(directionId)) fail(400, 'design_direction_invalid', 'validation', 'Direction must identify one project change.');
  await folders.prepare(projectId);
  const result = await folders.sandbox.exec(projectId, [SANDBOX_NODE, '-e', DESIGN_SOURCE_SCRIPT, '--', SANDBOX_PROJECT_ROOT, directionId ?? ''], { timeoutMs: 30_000 });
  if (result.exitCode !== 0 && result.stderr.toString('utf8') === 'direction_missing') fail(404, 'design_direction_not_found', 'validation', 'The selected design direction does not exist.');
  if (result.exitCode !== 0 || result.timedOut) fail(503, 'design_basis_unavailable', 'capability', 'Design basis could not be read consistently; previous evidence is historical.');
  let data: { files?: DesignSourceFile[] };
  try { data = JSON.parse(result.stdout.toString('utf8')); } catch { return fail(503, 'design_basis_unavailable', 'capability', 'Design basis read was incomplete.'); }
  if (!Array.isArray(data.files) || data.files.some(file => typeof file.path !== 'string' || typeof file.content !== 'string')) fail(503, 'design_basis_unavailable', 'capability', 'Design basis read was incomplete.');
  return data.files;
}
