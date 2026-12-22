// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { AgentExecutionContext, FolderAuthorizationRequest, LocalAgentInventory, ProjectFolderBinding, ProjectFolderList, ScopedMcpServer, ScopedMcpServerList } from '@aimo/contracts/web';
import { ApiClient, ApiFailure } from '../api.js';
import { folderText as text } from './project-folder-access.text.js';

export const folderKey = (deviceId: string, workspaceId: string): string => JSON.stringify([deviceId, workspaceId]);
export const pendingAuthorization = (request?: FolderAuthorizationRequest): boolean => !!request && ['requested', 'awaiting_local_confirmation', 'confirmed_pending_binding'].includes(request.status);
export const folderAvailable = (folder: ProjectFolderBinding, list: ProjectFolderList): boolean => folder.projectId === list.projectId && folder.principalId === list.principalId && folder.enabled && folder.state === 'authorized' && folder.availability === 'available' && list.devices.some(device => device.deviceId === folder.deviceId && device.connectionState === 'online');
export interface FolderAccessState {
  inventory?: LocalAgentInventory;
  list?: ProjectFolderList; selected: string; serverIds: string[]; servers: ScopedMcpServer[];
  loading: boolean; busy: boolean; error: string; message: string; request?: FolderAuthorizationRequest;
}
/** Project-scoped UI session: late receipts can never update a different project's draft. */
export class ProjectFolderAccess {
  private listeners = new Set<() => void>();
  private alive = true;
  private generation = 0;
  private explicit: boolean;
  private requestInput?: { requestId: string; deviceId: string; readOnly: boolean; pathHint?: string };
  private selectionAtRequest?: number;
  private selectionRevision = 0;
  // A folder authorized from this panel becomes the task's scope without a separate Save click.
  private saveAuthorized = false;
  state: FolderAccessState;
  constructor(readonly api: ApiClient, readonly projectId: string, saved?: AgentExecutionContext, private readonly persist?: (context: AgentExecutionContext) => Promise<void>) {
    this.explicit = saved !== undefined;
    this.state = { selected: saved?.deviceId && saved.workspaceId ? folderKey(saved.deviceId, saved.workspaceId) : '', serverIds: saved?.mcpServerIds ?? [], servers: [], loading: true, busy: false, error: '', message: '' };
  }
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
  snapshot = () => this.state;
  private publish(patch: Partial<FolderAccessState>): void { if (!this.alive) return; this.state = { ...this.state, ...patch }; for (const listener of this.listeners) listener(); }
  dispose(): void { this.requestInput = undefined; this.alive = false; this.generation++; this.listeners.clear(); }
  get awaitingCreateReceipt(): boolean { return !!this.requestInput && !this.state.request; }
  get hasUnsettledRequest(): boolean { return !!this.requestInput || pendingAuthorization(this.state.request); }
  get selectedFolder(): ProjectFolderBinding | undefined { return this.state.list?.folders.find(folder => folderKey(folder.deviceId, folder.workspaceId) === this.state.selected); }
  get context(): AgentExecutionContext {
    const folder = this.selectedFolder;
    return folder ? { location: 'connector', deviceId: folder.deviceId, workspaceId: folder.workspaceId, grantRevision: folder.grantRevision, mcpServerIds: [...this.state.serverIds] } : { location: 'cloud', mcpServerIds: [...this.state.serverIds] };
  }
  get canSave(): boolean { return !this.state.loading && !this.state.busy && !this.state.error && (!this.state.selected || !!this.selectedFolder && folderAvailable(this.selectedFolder, this.state.list!)) && !this.unavailableMcp; }
  get unavailableMcp(): boolean { return this.state.serverIds.some(id => !this.state.servers.some(server => server.serverId === id && server.enabled && ['configured', 'connected'].includes(server.status))); }
  private acceptList(list: ProjectFolderList): void {
    if (list.projectId !== this.projectId || list.principalId !== this.api.session?.principal.principalId) throw new Error('folder_identity_mismatch');
    let selected = this.state.selected;
    if (!this.explicit) {
      const folder = list.folders.find(value => value.workspaceId === list.defaultWorkspaceId && folderAvailable(value, list));
      selected = folder ? folderKey(folder.deviceId, folder.workspaceId) : '';
      this.explicit = true;
    }
    const request = this.state.request ? list.requests.find(value => value.authorizationId === this.state.request!.authorizationId) ?? this.state.request : this.requestInput ? undefined : list.requests.find(pendingAuthorization);
    this.publish({ list, selected, ...(request ? { request } : {}) });
    if (request) this.acceptRequest(request);
  }
  private acceptRequest(request: FolderAuthorizationRequest): void {
    if (request.projectId !== this.projectId || request.principalId !== this.api.session?.principal.principalId) throw new Error('folder_identity_mismatch');
    this.publish({ request });
    if (request.status === 'authorized' && request.workspace && this.selectionAtRequest !== undefined) {
      if (this.selectionRevision === this.selectionAtRequest) { this.select(folderKey(request.workspace.deviceId, request.workspace.workspaceId), false); this.saveAuthorized = true; }
      this.selectionAtRequest = undefined;
      this.requestInput = undefined;
    } else if (!pendingAuthorization(request)) { this.requestInput = undefined; this.selectionAtRequest = undefined; }
  }
  async load(): Promise<void> {
    const generation = ++this.generation;
    try {
      const list = await this.api.request<ProjectFolderList>('listProjectFolders', { params: { id: this.projectId } });
      if (!this.alive || generation !== this.generation) return;
      this.acceptList(list);
      const folder = this.selectedFolder, selectionRevision = this.selectionRevision;
      const options = { params: { id: this.projectId }, ...(folder ? { query: { deviceId: folder.deviceId, workspaceId: folder.workspaceId } } : {}) };
      const [result, inventory] = await Promise.all([
        this.api.request<ScopedMcpServerList>('listScopedMcpServers', options),
        // Capability observations must not prevent folder authorization or MCP selection.
        folder ? this.api.request<LocalAgentInventory>('getAgentWorkspaces', options).catch(() => undefined) : undefined,
      ]);
      if (!this.alive || generation !== this.generation || selectionRevision !== this.selectionRevision) return;
      this.publish({ inventory: inventory?.deviceId === folder?.deviceId ? inventory : undefined, servers: result.servers.filter(server => server.location === 'cloud' || !!folder && server.deviceId === folder.deviceId), error: '', loading: false });
      this.flushAuthorizedSave();
    } catch (error) { if (generation === this.generation) this.publish({ loading: false, error: this.errorText(error) }); }
  }
  select(selected: string, refresh = true): void {
    this.selectionRevision++;
    this.saveAuthorized = false;
    this.explicit = true;
    this.publish({ selected, inventory: undefined, serverIds: this.state.serverIds.filter(id => this.state.servers.some(server => server.serverId === id && server.location === 'cloud' && server.enabled && ['configured', 'connected'].includes(server.status))), message: '' });
    if (refresh) { this.publish({ loading: true }); void this.load(); }
  }
  toggleServer(id: string, checked: boolean): void { this.publish({ serverIds: checked ? [...new Set([...this.state.serverIds, id])] : this.state.serverIds.filter(value => value !== id), message: '' }); }
  private errorText(error: unknown): string {
    if (error instanceof ApiFailure) {
      if (error.detail.code === 'workspace_drive_not_allowed') return text.workspaceDriveNotAllowed;
      if (error.status === 409 && error.detail.code !== 'folder_authorization_busy') return text.conflict;
      if (error.detail.code.includes('busy')) return text.busy;
      if (error.detail.code.includes('interactive_session')) return text.noSession;
      if (error.detail.code.includes('unsupported')) return text.upgrade;
      if (error.status === 0) return text.uncertain;
    }
    return text.failed;
  }
  private async action(work: () => Promise<void>): Promise<void> {
    if (this.state.busy || !this.alive) return;
    this.generation++;
    this.publish({ busy: true, error: '', message: '' });
    try { await work(); }
    catch (error) { if (error instanceof ApiFailure && error.status === 409) await this.load(); this.publish({ error: this.errorText(error) }); }
    finally { this.publish({ busy: false }); }
    this.flushAuthorizedSave();
  }
  private flushAuthorizedSave(): void {
    if (!this.saveAuthorized || !this.persist || this.state.busy || !this.canSave) return;
    this.saveAuthorized = false;
    void this.save(this.persist);
  }
  async create(deviceId: string, readOnly: boolean, pathHint?: string): Promise<void> {
    if (pendingAuthorization(this.state.request)) return;
    if (pathHint && pathHint.length > 4096) { this.publish({ error: text.pathInvalid }); return; }
    const candidate = pathHint?.trim() ? pathHint : undefined;
    if (this.requestInput && (this.requestInput.deviceId !== deviceId || this.requestInput.readOnly !== readOnly || this.requestInput.pathHint !== candidate)) { this.publish({ error: text.pathLocked }); return; }
    await this.action(async () => {
      if (!this.requestInput) {
        this.requestInput = { requestId: crypto.randomUUID(), deviceId, readOnly, ...(pathHint?.trim() ? { pathHint } : {}) };
        this.publish({ request: undefined });
      }
      this.selectionAtRequest ??= this.selectionRevision;
      let request: FolderAuthorizationRequest;
      try { request = await this.api.request<FolderAuthorizationRequest>('createProjectFolderAuthorization', { params: { id: this.projectId }, body: this.requestInput }); }
      catch (error) {
        // A rejected input never opened a prompt. Keep the editable draft, but retire its request identity.
        if (error instanceof ApiFailure && error.status === 400) { this.requestInput = undefined; this.selectionAtRequest = undefined; }
        throw error;
      }
      if (!this.alive) return;
      this.acceptRequest(request);
      await this.load();
    });
  }
  async retry(): Promise<void> {
    const input = this.requestInput;
    if (input && !pendingAuthorization(this.state.request)) await this.create(input.deviceId, input.readOnly, input.pathHint);
    else await this.load();
  }
  async cancel(): Promise<void> {
    const request = this.state.request;
    if (!pendingAuthorization(request)) return;
    await this.action(async () => {
      const result = await this.api.request<FolderAuthorizationRequest>('cancelProjectFolderAuthorization', { params: { id: this.projectId, authorizationId: request!.authorizationId } });
      if (!this.alive) return;
      this.acceptRequest(result); await this.load();
    });
  }
  async setDefault(): Promise<void> {
    const list = this.state.list, workspaceId = this.selectedFolder?.workspaceId ?? null;
    if (!list) return;
    await this.action(async () => { const result = await this.api.request<ProjectFolderList>('setProjectDefaultFolder', { params: { id: this.projectId }, body: { workspaceId, expectedRevision: list.revision } }); if (this.alive) { this.acceptList(result); this.publish({ message: text.defaultSet }); } });
  }
  async revoke(): Promise<void> {
    const list = this.state.list, folder = this.selectedFolder;
    if (!list || !folder) return;
    await this.action(async () => { const result = await this.api.request<ProjectFolderList>('revokeProjectFolder', { params: { id: this.projectId, workspaceId: folder.workspaceId }, body: { expectedRevision: list.revision } }); if (this.alive) this.acceptList(result); });
  }
  persistSelection(): Promise<void> { return this.persist ? this.save(this.persist) : Promise.resolve(); }
  async save(write: (context: AgentExecutionContext) => Promise<void>): Promise<void> {
    if (!this.canSave) return;
    const context = structuredClone(this.context);
    await this.action(async () => { await write(context); this.publish({ message: text.saved }); });
  }
}
