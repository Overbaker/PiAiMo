// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, parse, relative, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import type { LocalAgentWorkspace, ScopedMcpServer } from '@aimo/contracts/executor';
import { privateDirectory, privateWrite, ownerIdentity, protectOwner } from '../security.js';
import { ConnectorFailure } from '../errors.js';
import { allowedWorkspaceDrives, workspaceDriveAllowed } from './allowed-drives.js';

export interface GrantIdentity { principalId: string; projectId: string; deviceId: string }
export interface WorkspaceGrant { principalId?: string; projectId?: string; deviceId?: string; authorizationId?: string; binding?: 'pending' | 'authorized' | 'legacy'; id: string; path: string; label: string; revision: number; readOnly: boolean; enabled: boolean }
export interface RuntimePin { image: string; piVersion: string; validatedAt: string; protocolVersion: 2 }
export interface McpGrant { id: string; name: string; revision: number; enabled: boolean; command: string; args: string[]; workspaceIds: string[]; url?: string; token?: string }
interface Configuration { maxConcurrentJobs?: number; schemaVersion: 2; owner: string; workspaces: WorkspaceGrant[]; servers: McpGrant[]; runtime?: RuntimePin; previousRuntime?: RuntimePin }
export function localServerId(deviceId: string, id: string): string { return `connector:${deviceId}:${id}`; }
export function refusal(code: string): never { throw new ConnectorFailure(code, code, 'capability'); }
function inside(parent: string, child: string): boolean { const rel = relative(parent, child); return !rel || (!rel.startsWith('..') && !isAbsolute(rel)); }
export function canonicalWorkspace(path: string, protectedPaths: string[]): string {
  if (!isAbsolute(path) || /[\x00\r\n,]/.test(path)) refusal('workspace_path_invalid');
  const full = resolve(path); const actual = realpathSync(full);
  if (actual !== full || !lstatSync(full).isDirectory() || full === parse(full).root) refusal('workspace_path_unsafe');
  let ancestor = full;
  while (true) { if (lstatSync(ancestor).isSymbolicLink()) refusal('workspace_path_unsafe'); const parent = dirname(ancestor); if (parent === ancestor) break; ancestor = parent; }
  for (const protectedPath of protectedPaths) { const protectedRoot = resolve(protectedPath); if (inside(full, protectedRoot) || inside(protectedRoot, full)) refusal('workspace_path_protected'); }
  return actual;
}
interface LocalAgentConfigOptions {
  platform?: NodeJS.Platform;
  allowedDrives?: () => readonly string[];
  canonicalize?: typeof canonicalWorkspace;
}
export class LocalAgentConfig {
  readonly directory: string;
  readonly path: string;
  readonly protectedPaths: string[];
  private readonly platform: NodeJS.Platform;
  private readonly allowedDrives: () => readonly string[];
  private readonly canonicalize: typeof canonicalWorkspace;
  constructor(directory: string, protectedPaths: string[] = [join(homedir(), '.aimo'), join(homedir(), '.pi'), resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')], options: LocalAgentConfigOptions = {}) {
    this.platform = options.platform ?? process.platform;
    this.allowedDrives = options.allowedDrives ?? allowedWorkspaceDrives;
    this.canonicalize = options.canonicalize ?? canonicalWorkspace;
    this.directory = privateDirectory(directory); this.path = join(this.directory, 'config.json');
    if (existsSync(this.path)) protectOwner(this.path);
    this.protectedPaths = [dirname(directory), directory, ...protectedPaths, ...(process.platform === 'win32' ? [process.env.SystemRoot, process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.ProgramData].filter((value): value is string => !!value) : [])];
  }
  read(): Configuration {
    if (existsSync(this.path) && lstatSync(this.path).isSymbolicLink()) refusal('unsafe_storage_path');
    const config: Configuration = existsSync(this.path) ? JSON.parse(readFileSync(this.path, 'utf8')) : { schemaVersion: 2, owner: ownerIdentity(), workspaces: [], servers: [] };
    if (config.owner !== ownerIdentity()) refusal('local_agent_owner_mismatch');
    if (config.schemaVersion !== undefined && config.schemaVersion !== 2) refusal('local_agent_config_version_unsupported');
    config.schemaVersion = 2;
    for (const grant of config.workspaces) if (!grant.principalId || !grant.projectId || !grant.deviceId) grant.binding = 'legacy';
    return config;
  }
  get maxConcurrentJobs(): number { const value = this.read().maxConcurrentJobs; return Number.isSafeInteger(value) && value! > 0 ? value! : 16; }
  setMaxConcurrentJobs(value: number): void {
    if (!Number.isSafeInteger(value) || value < 1) refusal('local_agent_concurrency_invalid');
    const config = this.read(); config.maxConcurrentJobs = value; this.save(config);
  }
  private save(config: Configuration): void { privateWrite(this.path, JSON.stringify(config)); }
  private driveAllowed(path: string): boolean { return this.platform !== 'win32' || workspaceDriveAllowed(path, this.allowedDrives()); }
  grant(path: string, label: string, readOnly: boolean, identity?: GrantIdentity, authorizationId?: string): WorkspaceGrant {
    if (!identity?.principalId || !identity.projectId || !identity.deviceId) refusal('workspace_project_identity_required');
    const actual = this.canonicalize(path, this.protectedPaths);
    if (!this.driveAllowed(actual)) refusal('workspace_drive_not_allowed');
    const config = this.read();
    let grant = config.workspaces.find(item => item.path === actual && item.principalId === identity.principalId && item.projectId === identity.projectId && item.deviceId === identity.deviceId && (!authorizationId || item.authorizationId === authorizationId));
    if (grant) Object.assign(grant, { label: label.slice(0, 160), readOnly, enabled: true, revision: grant.revision + 1 });
    else { if (config.workspaces.length >= 128) refusal('workspace_capacity'); grant = { principalId: identity.principalId, projectId: identity.projectId, deviceId: identity.deviceId, ...(authorizationId ? { authorizationId } : {}), binding: authorizationId ? 'pending' : 'authorized', id: randomUUID(), path: actual, label: label.slice(0, 160), readOnly, enabled: true, revision: 1 }; config.workspaces.push(grant); }
    this.save(config); return grant;
  }
  revoke(id: string): void { const config = this.read(); const grant = config.workspaces.find(item => item.id === id); if (!grant) refusal('workspace_missing'); grant.enabled = false; grant.revision++; this.save(config); }
  require(id: string, revision: number, readOnly: boolean, identity?: GrantIdentity): WorkspaceGrant {
    const grant = this.read().workspaces.find(item => item.id === id);
    if (!grant || !identity || grant.binding !== 'authorized' || grant.principalId !== identity.principalId || grant.projectId !== identity.projectId || grant.deviceId !== identity.deviceId || !grant.enabled || grant.revision !== revision || (grant.readOnly && !readOnly)) refusal('workspace_grant_stale');
    const actual = this.canonicalize(grant.path, this.protectedPaths);
    if (!this.driveAllowed(actual)) refusal('workspace_drive_not_allowed');
    return grant;
  }
  workspaces(deviceId: string, principalId?: string, projectId?: string): LocalAgentWorkspace[] {
    return this.read().workspaces.filter(g => g.binding === 'authorized' && g.deviceId === deviceId && g.principalId === principalId && g.projectId === projectId).map(grant => {
      const value: LocalAgentWorkspace = { workspaceId: grant.id, deviceId, label: grant.label, revision: grant.revision, readOnly: grant.readOnly, enabled: grant.enabled, availability: grant.enabled ? 'available' : 'revoked' };
      try {
        if (grant.enabled) {
          const actual = this.canonicalize(grant.path, this.protectedPaths);
          if (!this.driveAllowed(actual)) { value.availability = 'unavailable'; value.reason = 'workspace_drive_not_allowed'; }
        }
      } catch { value.availability = 'unavailable'; value.reason = 'workspace_path_unsafe'; }
      return value;
    });
  }
  commitAuthorization(authorizationId: string, identity: GrantIdentity): WorkspaceGrant {
    const config = this.read(); const grant = config.workspaces.find(g => g.authorizationId === authorizationId);
    if (!grant || !grant.enabled || grant.principalId !== identity.principalId || grant.projectId !== identity.projectId || grant.deviceId !== identity.deviceId || grant.binding === 'legacy') refusal('workspace_binding_invalid');
    const actual = this.canonicalize(grant.path, this.protectedPaths);
    if (!this.driveAllowed(actual)) refusal('workspace_drive_not_allowed');
    grant.binding = 'authorized'; this.save(config); return grant;
  }
  abandonAuthorization(authorizationId: string): void {
    const config = this.read(); const grant = config.workspaces.find(g => g.authorizationId === authorizationId);
    if (grant?.binding === 'pending') { config.workspaces = config.workspaces.filter(item => item.id !== grant.id); this.save(config); }
  }
  setRuntime(pin: RuntimePin): void { const config = this.read(); config.previousRuntime = config.runtime; config.runtime = pin; this.save(config); }
  rollback(): void { const config = this.read(); if (!config.previousRuntime) refusal('runtime_rollback_unavailable'); [config.runtime, config.previousRuntime] = [config.previousRuntime, config.runtime]; this.save(config); }
  addMcp(name: string, command: string, args: string[], workspaceIds: string[]): McpGrant {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name) || !command || !workspaceIds.length || workspaceIds.some(id => !this.read().workspaces.some(w => w.id === id && w.enabled && w.binding === 'authorized'))) refusal('mcp_grant_invalid');
    const config = this.read(); if (config.servers.length >= 128) refusal('mcp_capacity');
    const old = config.servers.find(server => server.name === name);
    const server: McpGrant = { id: old?.id ?? randomUUID(), name, revision: (old?.revision ?? 0) + 1, enabled: true, command, args, workspaceIds };
    config.servers = [...config.servers.filter(item => item.id !== server.id), server]; this.save(config); return server;
  }
  addHttpMcp(name: string, url: string, workspaceIds: string[], token?: string): McpGrant {
    const parsed = new URL(url);
    if ((parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname))) || parsed.username || parsed.password || parsed.hash) refusal('mcp_endpoint_invalid');
    const server = this.addMcp(name, 'http-broker', [], workspaceIds); const config = this.read();
    const saved = config.servers.find(s => s.id === server.id)!; saved.url = parsed.href; if (token) saved.token = token; this.save(config); return saved;
  }
  revokeMcp(id: string): void { const config = this.read(); const server = config.servers.find(item => item.id === id); if (!server) refusal('mcp_missing'); server.enabled = false; server.revision++; this.save(config); }
  servers(deviceId: string): ScopedMcpServer[] { return this.read().servers.map(s => ({ serverId: localServerId(deviceId, s.id), name: s.name, location: 'connector', deviceId, enabled: s.enabled, revision: s.revision, status: s.enabled ? 'configured' : 'disabled' })); }
}
