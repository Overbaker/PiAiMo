// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ConversationRuntime, ExtensionProfile, ExtensionProfileUpdate, Project, ProjectSettingsUpdate } from '@aimo/contracts';
import { assertContract } from '@aimo/contracts';
import type { Actor } from '../auth.js';
import { CloudError, fail, now, type Store } from '../store.js';
import type { DurableAuthorization } from './authorization.js';

export interface ProjectRuntimeSettings {
  defaultRuntime: ConversationRuntime;
  barrier: 'open' | 'draining';
  profile?: ExtensionProfile;
}

export class DurableProjectSettings {
  constructor(readonly store: Store, readonly authorization: DurableAuthorization, readonly validateProfile: (names: readonly string[]) => unknown,
    readonly defaultProfile: () => readonly string[] | undefined = () => undefined) {
    store.db.exec(`CREATE TABLE IF NOT EXISTS durable_project_settings (
      project_id TEXT PRIMARY KEY, default_runtime TEXT NOT NULL DEFAULT 'durable-1'
        CHECK(default_runtime IN ('legacy-0.85','durable-1')),
      barrier TEXT NOT NULL DEFAULT 'open' CHECK(barrier IN ('open','draining')),
      profile_json TEXT
    )`);
  }

  read(projectId: string): ProjectRuntimeSettings {
    const row = this.store.db.prepare('SELECT * FROM durable_project_settings WHERE project_id=?').get(projectId);
    return row ? { defaultRuntime: 'durable-1', barrier: row.barrier as ProjectRuntimeSettings['barrier'],
      ...(row.profile_json === null ? {} : { profile: JSON.parse(String(row.profile_json)) as ExtensionProfile }) }
      : { defaultRuntime: 'durable-1', barrier: 'open' };
  }

  updateProfile(actor: Actor, projectId: string, request: ExtensionProfileUpdate): ExtensionProfile {
    this.authorization.project(actor, projectId, true);
    assertContract('ExtensionProfileUpdate', request);
    try { this.validateProfile(request.extensions); }
    catch (error) {
      if (error instanceof CloudError) throw error;
      fail(400, 'extension_profile_invalid', 'validation', 'Extension profile contains an unknown or unapproved extension.');
    }
    return this.store.transaction(() => {
      this.store.admit();
      const previous = this.read(projectId).profile;
      if ((previous?.revision ?? 0) !== request.expectedRevision) fail(409, 'extension_profile_conflict', 'conflict', 'Project extension profile changed.');
      const profile: ExtensionProfile = { revision: request.expectedRevision + 1, extensions: [...request.extensions] };
      this.ensure(projectId);
      this.store.db.prepare('UPDATE durable_project_settings SET profile_json=? WHERE project_id=?').run(JSON.stringify(profile), projectId);
      return profile;
    });
  }

  updateSettings(actor: Actor, projectId: string, request: ProjectSettingsUpdate): Project {
    assertContract('ProjectSettingsUpdate', request);
    this.authorization.project(actor, projectId, request.formalSpecs !== undefined);
    if (actor.kind === 'user') {
      const membership = this.store.get<{ role?: string }>('membership', actor.principalId + ':' + projectId);
      if (membership?.role !== undefined && !['owner', 'admin', 'editor'].includes(membership.role)) fail(403, 'project_settings_forbidden', 'auth', 'Only project owners and editors may change settings.');
    }
    return this.store.transaction(() => {
      this.store.admit();
      const project = this.store.require<Project>('project', projectId);
      const previous = project.settings ?? { approvalMode: 'ask' as const, revision: 0 };
      if (previous.revision !== request.expectedRevision) fail(409, 'project_settings_conflict', 'conflict', 'Project settings changed.');
      const formalSpecs = request.formalSpecs ?? previous.formalSpecs;
      const next: Project = { ...project, updatedAt: now(), settings: { approvalMode: request.approvalMode, revision: previous.revision + 1,
        ...(formalSpecs === undefined ? {} : { formalSpecs }) } };
      this.store.put('project', projectId, next);
      return next;
    });
  }

  project(project: Project): Project {
    const { profile, defaultRuntime } = this.read(project.projectId);
    const defaults = this.defaultProfile();
    const effectiveProfile = profile ?? (defaults ? assertContract<ExtensionProfile>('ExtensionProfile', { revision: 0, extensions: [...defaults] }) : undefined);
    return { ...project, settings: { ...(project.settings ?? { approvalMode: 'ask', revision: 0 }), formalSpecs: project.settings?.formalSpecs ?? false },
      defaultRuntime, ...(effectiveProfile ? { extensionProfile: effectiveProfile } : {}) };
  }

  setRuntime(projectId: string, runtime: ConversationRuntime, barrier: ProjectRuntimeSettings['barrier'] = 'open'): void {
    assertContract('ConversationRuntime', runtime);
    this.ensure(projectId);
    this.store.db.prepare('UPDATE durable_project_settings SET default_runtime=?, barrier=? WHERE project_id=?').run(runtime, barrier, projectId);
  }

  private ensure(projectId: string): void {
    this.store.db.prepare('INSERT OR IGNORE INTO durable_project_settings(project_id) VALUES (?)').run(projectId);
  }
}
