// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { posix } from 'node:path';
import { assertContract } from '@aimo/contracts';
import type { ProjectFileEntry, ProjectFileList, ProjectOpenSpecItem, ProjectOpenSpecOverview, SchemaName } from '@aimo/contracts';
import type { Actor } from '../auth.js';
import { SANDBOX_NODE, SANDBOX_OPENSPEC, type ProjectSandbox, type SandboxExecResult } from '../sandbox/contract.js';
import { CloudError, fail } from '../store.js';

/**
 * Read-only project folder endpoints (design D6): the project's OpenSpec ledger and its files.
 * Every command and file read runs inside the project sandbox, where only the project folder is
 * mounted; nothing here touches the host copy of the folder, so links created by agents resolve
 * against the sandbox view and are refused when they leave /project.
 */
const operations = new Set(['getProjectOpenSpec', 'getProjectOpenSpecItem', 'listProjectFiles', 'getProjectFileContent']);
export function isProjectFilesOperation(operation: string): boolean { return operations.has(operation); }

export type ProjectFilesResult = { kind: 'json'; value: unknown } | { kind: 'bytes'; bytes: Buffer; headers: Record<string, string> };

/** Project membership check; `AiMoSessionService.project` satisfies it. */
export interface ProjectMembership { project(actor: Actor, projectId: string): unknown }
/** `ProjectWorkspace` satisfies it: reads first finish the project's folder initialisation (a no-op once done). */
export interface ProjectFolders { readonly sandbox: ProjectSandbox; prepare(projectId: string): Promise<void> }

export const PROJECT_FILE_MAX_BYTES = 5 * 1024 * 1024;
const LIST_LIMIT = 5000;
const FILE_TIMEOUT_MS = 30_000;
const OPENSPEC_TIMEOUT_MS = 60_000;
const OPENSPEC_LIST_LIMIT = 1024;
const OPENSPEC_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// Both scripts take the normalised relative path as their only argument and never follow a link out of /project.
const LIST_SCRIPT = `
const fs = require('fs'), path = require('path'); const root = '/project'; const rel = process.argv[1];
const failed = error => ({ status: error && (error.code === 'ENOENT' || error.code === 'ENOTDIR') ? 'not_found' : error && (error.code === 'EACCES' || error.code === 'EPERM') ? 'forbidden' : 'error' });
function list() {
  let real; try { real = fs.realpathSync(path.join(root, rel)); } catch (error) { return failed(error); }
  if (real !== root && !real.startsWith(root + '/')) return { status: 'outside' };
  let dir; try { if (!fs.statSync(real).isDirectory()) return { status: 'not_directory' }; dir = fs.opendirSync(real); } catch (error) { return failed(error); }
  const entries = []; let truncated = false; let entry;
  try {
    while ((entry = dir.readSync()) !== null) {
      if (entries.length >= ${LIST_LIMIT}) { truncated = true; break; }
      let stat; try { stat = fs.lstatSync(path.join(real, entry.name)); } catch { continue; }
      let modifiedAt; try { modifiedAt = stat.mtime.toISOString(); } catch { modifiedAt = new Date(0).toISOString(); }
      entries.push({ name: entry.name, type: stat.isSymbolicLink() ? 'symlink' : stat.isDirectory() ? 'directory' : stat.isFile() ? 'file' : 'other', size: stat.size, modifiedAt });
    }
    dir.closeSync();
  } catch (error) { return failed(error); }
  return { status: 'ok', entries, truncated };
}
// No process.exit: the process ends once stdout has flushed, so a large listing is never cut short.
process.stdout.write(JSON.stringify(list()));
`;
const CONTENT_SCRIPT = `
const fs = require('fs'), path = require('path'); const root = '/project'; const rel = process.argv[1]; const max = ${PROJECT_FILE_MAX_BYTES};
const status = value => { process.stderr.write('\\n' + JSON.stringify(value) + '\\n'); process.exit(value.status === 'ok' ? 0 : 3); };
const failed = error => status({ status: error && (error.code === 'ENOENT' || error.code === 'ENOTDIR') ? 'not_found' : error && error.code === 'ELOOP' ? 'outside' : error && (error.code === 'EACCES' || error.code === 'EPERM') ? 'forbidden' : 'error' });
let real; try { real = fs.realpathSync(path.join(root, rel)); } catch (error) { failed(error); }
if (real !== root && !real.startsWith(root + '/')) status({ status: 'outside' });
let fd; try { fd = fs.openSync(real, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch (error) { failed(error); }
const stat = fs.fstatSync(fd);
if (!stat.isFile()) status({ status: 'not_file' });
if (stat.size > max) status({ status: 'too_large', size: stat.size });
const buffer = Buffer.alloc(max + 1); let size = 0, read;
try { while (size <= max && (read = fs.readSync(fd, buffer, size, max + 1 - size, null)) > 0) size += read; } catch (error) { failed(error); }
if (size > max) status({ status: 'too_large', size });
process.stdout.write(buffer.subarray(0, size), () => status({ status: 'ok', size }));
`;

const TEXT = 'text/plain; charset=utf-8';
const MEDIA: Record<string, string> = {
  '.md': 'text/markdown; charset=utf-8', '.txt': TEXT, '.log': TEXT, '.yaml': TEXT, '.yml': TEXT, '.toml': TEXT, '.ini': TEXT, '.cfg': TEXT,
  '.py': TEXT, '.js': TEXT, '.mjs': TEXT, '.cjs': TEXT, '.ts': TEXT, '.cs': TEXT, '.sh': TEXT, '.html': TEXT, '.htm': TEXT, '.xml': TEXT, '.ghx': TEXT,
  '.json': 'application/json; charset=utf-8', '.csv': 'text/csv; charset=utf-8', '.tsv': 'text/tab-separated-values; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp',
  '.pdf': 'application/pdf', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.obj': TEXT, '.stl': 'model/stl',
};
/** Agent-written files are untrusted: never rendered as active same-origin content. */
function contentHeaders(path: string, size: number): Record<string, string> {
  return {
    'Content-Type': MEDIA[posix.extname(path).toLowerCase()] ?? 'application/octet-stream',
    'Content-Length': String(size),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Content-Security-Policy': "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'",
  };
}

/** Validates a `path` query value: relative to /project, no NUL, normalised, inside the folder. Returns '' for the folder itself. */
export function projectFilePath(values: string[], required: boolean): string {
  if (values.length > 1) fail(400, 'project_path_invalid', 'validation', 'Give the path query parameter at most once.');
  const raw = values[0];
  if (raw === undefined) { if (required) fail(400, 'project_path_invalid', 'validation', 'The path query parameter is required.'); return ''; }
  if (raw.length > 4096 || raw.includes('\0') || raw.startsWith('/')) fail(400, 'project_path_invalid', 'validation', 'Path must be relative to the project folder, without NUL.');
  const normal = posix.normalize(raw === '' ? '.' : raw).replace(/\/+$/, '');
  if (normal === '..' || normal.startsWith('../')) fail(400, 'project_path_invalid', 'validation', 'Path leaves the project folder.');
  return normal === '.' || normal === '' ? '' : normal;
}

type ScriptStatus = { status: 'ok' | 'not_found' | 'outside' | 'forbidden' | 'not_directory' | 'not_file' | 'too_large' | 'error'; size?: number; entries?: Omit<ProjectFileEntry, 'path'>[]; truncated?: boolean };

export class ProjectFilesHttp {
  constructor(private readonly membership: ProjectMembership, private readonly folders?: ProjectFolders) {}

  /** Session, Origin and route matching precede this adapter; it authorises project membership itself. */
  async handle(operation: string, actor: Actor, params: Record<string, string>, query: URLSearchParams): Promise<ProjectFilesResult> {
    const projectId = params.id!;
    this.membership.project(actor, projectId);
    switch (operation) {
      case 'getProjectOpenSpec': return { kind: 'json', value: await this.openSpec(projectId) };
      case 'getProjectOpenSpecItem': return { kind: 'json', value: await this.openSpecItem(projectId, params.kind!, params.name!) };
      case 'listProjectFiles': return { kind: 'json', value: await this.list(projectId, projectFilePath(query.getAll('path'), false)) };
      case 'getProjectFileContent': return this.content(projectId, projectFilePath(query.getAll('path'), true));
      default: return fail(500, 'route_unimplemented', 'capability', 'Published route has no implementation.');
    }
  }

  private async openSpec(projectId: string): Promise<ProjectOpenSpecOverview> {
    const [changes, specs] = await Promise.all([
      this.openSpecList(projectId, [...SANDBOX_OPENSPEC, 'list', '--json'], 'changes'),
      this.openSpecList(projectId, [...SANDBOX_OPENSPEC, 'list', '--specs', '--json'], 'specs'),
    ]);
    if (!changes || !specs) return { initialized: false, changes: [], specs: [] };
    return valid('ProjectOpenSpecOverview', { initialized: true, changes, specs }, 'openspec_output_invalid');
  }

  /** undefined when the project folder has no OpenSpec root yet. */
  private async openSpecList(projectId: string, argv: string[], field: 'changes' | 'specs'): Promise<Record<string, unknown>[] | undefined> {
    const result = await this.run(projectId, argv, OPENSPEC_TIMEOUT_MS);
    const output = parseObject(result.stdout);
    if (openSpecStatus(output).some(entry => entry.code === 'no_openspec_root')) return undefined;
    if (result.exitCode !== 0) fail(502, 'openspec_failed', 'execution', 'OpenSpec could not list the project ' + field + '.');
    const list = output?.[field];
    if (!Array.isArray(list)) fail(502, 'openspec_output_invalid', 'execution', 'OpenSpec returned no ' + field + ' list.');
    return list.filter((entry): entry is Record<string, unknown> => !!entry && typeof entry === 'object' && !Array.isArray(entry)).slice(0, OPENSPEC_LIST_LIMIT);
  }

  private async openSpecItem(projectId: string, kind: string, name: string): Promise<ProjectOpenSpecItem> {
    if (kind !== 'change' && kind !== 'spec') fail(400, 'openspec_kind_invalid', 'validation', 'OpenSpec item kind must be change or spec.');
    if (name.length > 128 || !OPENSPEC_NAME.test(name)) fail(400, 'openspec_name_invalid', 'validation', 'OpenSpec item name must be a kebab-case identifier.');
    const result = await this.run(projectId, [...SANDBOX_OPENSPEC, 'show', name, '--type', kind, '--json', '--no-interactive'], OPENSPEC_TIMEOUT_MS);
    const output = parseObject(result.stdout);
    if (result.exitCode !== 0) {
      const missing = openSpecStatus(output).some(entry => entry.code === 'no_openspec_root' || (entry.code === 'show_error' && /not found/i.test(String(entry.message ?? ''))));
      if (missing) fail(404, 'openspec_item_not_found', 'validation', 'The project has no OpenSpec ' + kind + ' with this name.');
      fail(502, 'openspec_failed', 'execution', 'OpenSpec could not show the ' + kind + '.');
    }
    if (!output) fail(502, 'openspec_output_invalid', 'execution', 'OpenSpec output is not a JSON object.');
    return valid('ProjectOpenSpecItem', { kind, name, item: output }, 'openspec_output_invalid');
  }

  private async list(projectId: string, path: string): Promise<ProjectFileList> {
    const result = await this.run(projectId, [SANDBOX_NODE, '-e', LIST_SCRIPT, '--', path], FILE_TIMEOUT_MS);
    const output = result.exitCode === 0 ? parseObject(result.stdout) as ScriptStatus | undefined : undefined;
    if (!output) fail(502, 'project_sandbox_failed', 'execution', 'The project sandbox could not list the folder.');
    // The project folder itself is empty, not missing, before anything has been written to it.
    if (output.status === 'not_found' && path === '') return { path, entries: [], truncated: false };
    this.refuse(output.status, 'not_directory', 'project_path_not_directory', 'Path is not a directory.');
    const entries = (output.entries ?? []).map(entry => ({ ...entry, path: path === '' ? entry.name : path + '/' + entry.name }));
    entries.sort((a, b) => Number(b.type === 'directory') - Number(a.type === 'directory') || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return valid('ProjectFileList', { path, entries, truncated: output.truncated === true }, 'project_sandbox_failed');
  }

  private async content(projectId: string, path: string): Promise<ProjectFilesResult> {
    const result = await this.run(projectId, [SANDBOX_NODE, '-e', CONTENT_SCRIPT, '--', path], FILE_TIMEOUT_MS);
    const output = result.exitCode === 0 || result.exitCode === 3 ? parseObject(Buffer.from(result.stderr.toString('utf8').trim().split('\n').pop() ?? '')) as ScriptStatus | undefined : undefined;
    if (!output) fail(502, 'project_sandbox_failed', 'execution', 'The project sandbox could not read the file.');
    if (output.status === 'too_large') fail(413, 'project_file_too_large', 'validation', 'File exceeds the 5 MiB read limit.');
    this.refuse(output.status, 'not_file', 'project_path_not_file', 'Path is not a regular file.');
    // A sandbox output cap must never be mistaken for the file's end.
    if (result.stdout.length !== output.size) fail(502, 'project_sandbox_failed', 'execution', 'The project sandbox returned an incomplete file.');
    return { kind: 'bytes', bytes: result.stdout, headers: contentHeaders(path, result.stdout.length) };
  }

  private refuse(status: ScriptStatus['status'], wrongKind: 'not_directory' | 'not_file', wrongKindCode: string, wrongKindMessage: string): void {
    if (status === 'ok') return;
    if (status === 'not_found') fail(404, 'project_path_not_found', 'validation', 'Path does not exist in the project folder.');
    if (status === 'outside') fail(400, 'project_path_invalid', 'validation', 'Path resolves outside the project folder.');
    if (status === 'forbidden') fail(403, 'project_path_forbidden', 'auth', 'Path is not readable in the project sandbox.');
    if (status === wrongKind) fail(400, wrongKindCode, 'validation', wrongKindMessage);
    fail(502, 'project_sandbox_failed', 'execution', 'The project sandbox could not read the path.');
  }

  private async run(projectId: string, argv: string[], timeoutMs: number): Promise<SandboxExecResult> {
    if (!this.folders) throw new CloudError(503, 'project_sandbox_unavailable', 'capability', 'Project sandboxes are not configured on this service.');
    let result: SandboxExecResult;
    try {
      await this.folders.prepare(projectId);
      result = await this.folders.sandbox.exec(projectId, argv, { timeoutMs });
    }
    catch (error) {
      if (error instanceof CloudError) throw error;
      throw new CloudError(503, 'project_sandbox_unavailable', 'capability', 'The project sandbox is not available.', undefined, 'retry_same_request');
    }
    if (result.timedOut) throw new CloudError(504, 'project_sandbox_timeout', 'transport', 'The project sandbox did not answer in time.', undefined, 'retry_same_request');
    if (result.exitCode === null) throw new CloudError(503, 'project_sandbox_unavailable', 'capability', 'The project sandbox stopped during the request.', undefined, 'retry_same_request');
    return result;
  }
}

function parseObject(bytes: Buffer): Record<string, unknown> | undefined {
  try { const value: unknown = JSON.parse(bytes.toString('utf8')); return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined; }
  catch { return undefined; }
}
function openSpecStatus(output: Record<string, unknown> | undefined): { code?: unknown; message?: unknown }[] {
  return Array.isArray(output?.status) ? output.status.filter(entry => !!entry && typeof entry === 'object') as { code?: unknown; message?: unknown }[] : [];
}
/** Sandbox output that does not fit the published DTO is a sandbox failure, not a client error. */
function valid<T>(schema: SchemaName, value: unknown, code: string): T {
  try { return assertContract<T>(schema, value); }
  catch { return fail(502, code, 'execution', 'The project sandbox returned output outside the published protocol.'); }
}
