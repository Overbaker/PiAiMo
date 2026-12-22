// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { expect, type Page } from '@playwright/test';
import type { CanvasTaskArea, RunReceipt, WorkerRunConfig } from '@aimo/contracts';
import type { Actor } from '../apps/cloud/src/auth.js';
import { CanvasTaskAreas } from '../apps/cloud/src/canvas/task-areas.js';
import type { AiMoSessionService } from '../apps/cloud/src/sessions.js';
import { id } from '../apps/cloud/src/store.js';

// Canvas task areas replace conversations: each named area holds one discussion and shows its runs as task cards.
export class CanvasTasks {
  readonly areas: CanvasTaskAreas;
  constructor(private readonly service: AiMoSessionService, private readonly actor: Actor) { this.areas = new CanvasTaskAreas(service); }

  createArea(projectId: string, boardId: string, title: string): CanvasTaskArea {
    return this.areas.create(this.actor, projectId, { boardId, title, expectedBoardRevision: this.service.board(this.actor, boardId).revision, clientRequestId: id() });
  }

  /** Submits as the canvas composer does, so the run gets a task card in the area. */
  submit(areaId: string, intent: string, workerConfig?: WorkerRunConfig): RunReceipt {
    const area = this.areas.read(this.actor, areaId), clientRequestId = id();
    const conversationId = area.discussionRefs[0] ?? this.service.createConversation(this.actor, area.projectId, { title: area.title }).conversationId;
    return this.areas.submit(this.actor, areaId, { clientRequestId, conversationId, expectedAreaRevision: area.revision, expectedWorkingSetRevision: this.service.getWorkingSet(this.actor, conversationId).revision,
      intent: { clientRequestId, intent, boardId: area.boardId, expectedBoardRevision: this.service.board(this.actor, area.boardId).revision, inputArtifactRefs: [], selectionRefs: [], annotations: [], ...(workerConfig ? { workerConfig } : {}) } }).receipt;
  }

  /** Places runs recorded outside the canvas (persisted evidence, fixtures) on an area as task cards. */
  place(areaId: string, conversationId: string, runIds: string[]): CanvasTaskArea {
    const { areaId: _id, projectId: _project, boardId, revision, boardRevision: _board, createdAt: _created, updatedAt: _updated, ...area } = this.areas.read(this.actor, areaId);
    const placements = runIds.map((runId, index) => ({ placementId: id(), resourceRef: { kind: 'task' as const, resourceId: runId }, position: { x: index * 370, y: 0 }, width: 340, height: 250, collapsed: false, locked: false }));
    return this.areas.update(this.actor, areaId, { ...area, expectedRevision: revision, expectedBoardRevision: this.service.board(this.actor, boardId).revision,
      discussionRefs: [...new Set([...area.discussionRefs, conversationId])], runRefs: [...new Set([...area.runRefs, ...runIds])], placements: [...area.placements, ...placements] });
  }
}

/** Signs in from the home page, opens the project from the project library and selects the task area. */
export async function openCanvasArea(page: Page, url: string, account: string, credential: string, projectName: string, areaTitle?: string): Promise<void> {
  await page.goto(url);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.getByLabel('账号', { exact: true }).fill(account); await page.getByLabel('密码', { exact: true }).fill(credential);
  await page.getByRole('button', { name: '进入工作台 →' }).click();
  await openProjectCanvas(page, projectName, areaTitle);
}

/** Opens the project from the home page project library of a signed-in session, optionally selecting a task area. */
export async function openProjectCanvas(page: Page, projectName: string, areaTitle?: string): Promise<void> {
  await page.getByRole('navigation', { name: '项目库' }).getByRole('listitem', { name: projectName }).locator('[data-project-open]').click();
  await expect(page.getByRole('region', { name: '分层设计画布' })).toBeVisible();
  if (areaTitle) await page.getByLabel('当前任务区').selectOption({ label: areaTitle });
}

/** Worker packages of the task cards in the current area; each row's label names purpose, model, tier and state. */
export const packageRows = (page: Page) => page.locator('.design-resource-card ul.task-card-packages[aria-label="子任务"] > li');
export const packageLabels = (page: Page) => packageRows(page).evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label') ?? ''));
