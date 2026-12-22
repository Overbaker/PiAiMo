// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { CloudServices } from './index.js';
import { assertContract } from '@aimo/contracts';
import * as contracts from '@aimo/contracts';
import type { Board, BoardPatch, Project } from '@aimo/contracts';
import type { Actor } from '../auth.js';
import { fail, id, now } from '../store.js';
import { authorizeProjectWrite } from '../project-write.js';

export class ProjectBoardService {
  constructor(private readonly services: CloudServices) {}
  project(actor: Actor, projectId: string): Project {
    this.services.auth.authorize(actor, projectId);
    const project = this.services.store.require<Project>('project', projectId);
    return { ...project, settings: project.settings ?? { approvalMode: 'ask', revision: 0 } };
  }

  createProject(actor: Actor, name: string): Project {
    if (actor.kind !== 'user') fail(403, 'user_required', 'auth', 'Only users create projects.');
    const created = this.services.store.transaction(() => {
      this.services.store.admit(); const projectId = id(); const defaultBoardId = id(); const timestamp = now();
      const project: Project = { projectId, name, defaultBoardId, settings: { approvalMode: process.env.AIMO_DEFAULT_APPROVAL_MODE === 'yolo' ? 'yolo' : 'ask', revision: 0 }, createdAt: timestamp, updatedAt: timestamp };
      this.services.store.put('project', projectId, project); this.services.auth.grant(actor.principalId, projectId);
      this.services.store.put('membership', actor.principalId + ':' + projectId, { principalId: actor.principalId, projectId, role: 'owner' });
      this.services.store.put('board', defaultBoardId, { boardId: defaultBoardId, projectId, name: 'References', revision: 0, cards: [], annotations: [], updatedAt: timestamp } satisfies Board);
      return project;
    });
    // 2.1: new projects get their folder right away; a failure here is retried before the project's first run.
    if (this.services.options.projectWorkspace) void this.services.options.projectWorkspace.prepare(created.projectId).catch(() => undefined);
    return created;
  }

  updateProjectSettings(actor: Actor, projectId: string, request: contracts.ProjectSettingsUpdate): Project {
    assertContract('ProjectSettingsUpdate', request);
    if (actor.kind !== 'user') fail(403, 'user_required', 'auth', 'Only users may change project settings.');
    authorizeProjectWrite(this.services.auth, actor, projectId, 'project_settings_forbidden', 'Only project owners and editors may change settings.');
    return this.services.store.transaction(() => {
      this.services.store.admit();
      const project = this.services.project(actor, projectId);
      if (project.settings!.revision !== request.expectedRevision) fail(409, 'project_settings_conflict', 'conflict', 'Project settings changed. Refresh before trying again.', { currentRevision: project.settings!.revision });
      const updated: Project = { ...project, settings: { approvalMode: request.approvalMode, revision: request.expectedRevision + 1 }, updatedAt: now() };
      this.services.store.put('project', projectId, updated);
      return updated;
    });
  }

  board(actor: Actor, boardId: string): Board { const board = this.services.store.require<Board>('board', boardId); this.services.auth.authorize(actor, board.projectId); return board; }

  createBoard(actor: Actor, projectId: string, name: string): Board { this.services.project(actor, projectId); this.services.store.admit(); const board: Board = { boardId: id(), projectId, name, revision: 0, cards: [], annotations: [], updatedAt: now() }; this.services.store.put('board', board.boardId, board); return board; }

  patchBoard(actor: Actor, boardId: string, request: BoardPatch): Board {
    return this.services.store.transaction(() => {
      const board = this.services.board(actor, boardId); this.services.store.admit();
      if (board.revision !== request.expectedRevision) fail(409, 'board_revision_conflict', 'conflict', 'Board changed. Preserve your edits and reload its revision.', { currentRevision: board.revision });
      for (const operation of request.operations) {
        if (operation.kind === 'upsert_card' || operation.kind === 'upsert_annotation') {
          const value = operation.kind === 'upsert_card' ? operation.card : operation.annotation;
          if (this.services.artifacts.authorize(actor, value.artifactRef).projectId !== board.projectId) fail(403, 'artifact_forbidden', 'auth', 'Board reference belongs to a different project.');
        }
        if (operation.kind === 'upsert_card') { board.cards = board.cards.filter(c => c.cardId !== operation.card.cardId); board.cards.push(operation.card); }
        if (operation.kind === 'remove_card') board.cards = board.cards.filter(c => c.cardId !== operation.cardId);
        if (operation.kind === 'upsert_annotation') { board.annotations = board.annotations.filter(a => a.annotationId !== operation.annotation.annotationId); board.annotations.push(operation.annotation); }
        if (operation.kind === 'remove_annotation') board.annotations = board.annotations.filter(a => a.annotationId !== operation.annotationId);
        if (operation.kind === 'rename') board.name = operation.name;
      }
      board.revision++; board.updatedAt = now(); assertContract('Board', board); this.services.store.put('board', boardId, board); return board;
    });
  }
}
