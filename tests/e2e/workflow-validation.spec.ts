// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test, expect, type Page, type Request } from '@playwright/test';
import { validateWorkflow } from '../../apps/cloud/src/design-workflows/validation.js';
import { CloudError } from '../../apps/cloud/src/store.js';
import type { WorkflowVersion } from '../../apps/cloud/src/design-workflows/model.js';
import { canvasMenu, emptyPanePoint, openScenarioProject } from './workflow-helpers.js';

interface MockWorkflowState {
  workflowId: string;
  projectId: string;
  title: string;
  revision: number;
  nodes: Array<{ instanceId: string; kind: string; title: string; ports: any[]; workflowRef?: any }>;
  relations: any[];
  publicPorts: any[];
  publishedVersions: number[];
}

interface TaskAreaWrite {
  placementChanged: boolean;
  viewportChanged: boolean;
}

class WorkflowMockServer {
  readonly workflows = new Map<string, MockWorkflowState>();
  readonly requests: Array<{ method: string; url: string; postData?: any }> = [];
  readonly taskAreaWrites: TaskAreaWrite[] = [];
  readonly consoleErrors: string[] = [];
  readonly pageErrors: string[] = [];
  childWorkflowId?: string;
  validateHandler?: (workflowId: string) => Promise<{ status: number; body: any }>;
  private heldTaskAreaPatch?: { entered(): void; released: Promise<void> };

  constructor(readonly page: Page) {
    page.on('console', msg => {
      if (msg.type() === 'error') {
        this.consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', err => {
      this.pageErrors.push(err.message);
    });
    page.on('request', req => {
      const url = req.url();
      if (url.includes('/api/v1/')) {
        this.requests.push({
          method: req.method(),
          url,
          postData: req.postDataJSON() ?? undefined,
        });
      }
    });
  }

  holdNextTaskAreaPatch(): { entered: Promise<void>; release(): void } {
    let enter!: () => void;
    let release!: () => void;
    const entered = new Promise<void>(resolve => { enter = resolve; });
    const released = new Promise<void>(resolve => { release = resolve; });
    this.heldTaskAreaPatch = { entered: enter, released };
    return { entered, release };
  }

  async install() {
    const { page, workflows } = this;
    const areaId = 'area-mock-1';
    const areas = new Map<string, any>();

    // Mock resolveDesignResourceLink
    await page.route(/\/api\/v1\/design-resource-links\/resolve/, async (route, request) => {
      const body = request.postDataJSON() as any;
      const wf = workflows.get(body.resourceId);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          kind: body.resourceKind,
          projectId: body.projectId,
          boardId: body.boardId,
          resourceId: body.resourceId,
          version: body.version,
          title: wf?.title ?? '已发布标准流程',
          draftRevision: 1,
          ancestors: [],
          instancePath: body.instancePath ?? [],
        }),
      });
    });

    // Mock getDesignResourceGraph
    await page.route(/\/api\/v1\/projects\/[^/]+\/design-resources/, async route => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ resources: [], relations: [] }),
      });
    });

    // Mock task-areas
    await page.route(/\/api\/v1\/(?:projects\/[^/]+\/task-areas|task-areas\/[^/]+)/, async (route, request) => {
      const url = new URL(request.url());
      if (request.method() === 'GET') {
        if (url.pathname.includes('/projects/')) {
          await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ areas: Array.from(areas.values()) }) });
        } else {
          const id = url.pathname.split('/')[4]!;
          const area = areas.get(id) ?? {
            areaId: id,
            projectId: 'proj-1',
            boardId: 'board-1',
            title: '默认工作区',
            revision: 1,
            boardRevision: 1,
            workflowRefs: [],
            discussionRefs: [],
            runRefs: [],
            adoptedRefs: [],
            placements: [],
            viewport: { x: 0, y: 0, zoom: 1 },
            draft: { intent: '', references: [] },
            collapsed: false,
            createdAt: '2026-09-22T00:00:00Z',
            updatedAt: '2026-09-22T00:00:00Z',
          };
          await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(area) });
        }
        return;
      }
      if (request.method() === 'POST') {
        const body = request.postDataJSON() as any;
        const created = {
          areaId,
          projectId: 'proj-1',
          boardId: body.boardId ?? 'board-1',
          title: body.title ?? '默认工作区',
          revision: 1,
          boardRevision: body.expectedBoardRevision ?? 1,
          workflowRefs: [],
          discussionRefs: [],
          runRefs: [],
          adoptedRefs: [],
          placements: [],
          viewport: { x: 0, y: 0, zoom: 1 },
          draft: { intent: '', references: [] },
          collapsed: false,
          createdAt: '2026-09-22T00:00:00Z',
          updatedAt: '2026-09-22T00:00:00Z',
        };
        areas.set(areaId, created);
        await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify(created) });
        return;
      }
      if (request.method() === 'PATCH') {
        const update = request.postDataJSON() as any;
        const id = url.pathname.split('/')[4]!;
        const existing = areas.get(id) ?? {
          areaId: id,
          projectId: 'proj-1',
          boardId: 'board-1',
          title: '默认工作区',
          revision: 1,
          boardRevision: 1,
          workflowRefs: [],
          discussionRefs: [],
          runRefs: [],
          adoptedRefs: [],
          placements: [],
          viewport: { x: 0, y: 0, zoom: 1 },
          draft: { intent: '', references: [] },
          collapsed: false,
          createdAt: '2026-09-22T00:00:00Z',
          updatedAt: '2026-09-22T00:00:00Z',
        };
        this.taskAreaWrites.push({
          placementChanged: JSON.stringify(update.placements ?? existing.placements) !== JSON.stringify(existing.placements),
          viewportChanged: JSON.stringify(update.viewport ?? existing.viewport) !== JSON.stringify(existing.viewport),
        });
        const updated = { ...existing, ...update, revision: existing.revision + 1 };
        areas.set(id, updated);
        const held = this.heldTaskAreaPatch;
        if (held) {
          this.heldTaskAreaPatch = undefined;
          held.entered();
          await held.released;
        }
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(updated) });
        return;
      }
      await route.continue();
    });

    // Mock list and create design workflows
    await page.route(/\/api\/v1\/projects\/[^/]+\/design-workflows/, async (route, request) => {
      const url = new URL(request.url());
      const projectId = url.pathname.split('/')[4]!;
      if (request.method() === 'GET') {
        const list = Array.from(workflows.values()).filter(w => w.projectId === projectId).map(w => ({
          workflowId: w.workflowId,
          projectId: w.projectId,
          title: w.title,
          draftRevision: w.revision,
          publishedVersions: w.publishedVersions,
          createdAt: '2026-09-22T00:00:00Z',
          updatedAt: '2026-09-22T00:00:00Z',
        }));
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ workflows: list }) });
        return;
      }
      if (request.method() === 'POST') {
        const body = request.postDataJSON() as { title: string };
        const workflowId = 'wf-' + Math.random().toString(36).slice(2, 8);
        const isNestedParent = body.title === '嵌套父流程' && !!this.childWorkflowId;
        const state: MockWorkflowState = {
          workflowId,
          projectId,
          title: body.title,
          revision: 1,
          nodes: body.title.startsWith('视口意图空流程')
            ? []
            : isNestedParent
            ? [
                { instanceId: 'step_root', kind: 'action', title: '初始体量', ports: [] },
                {
                  instanceId: 'sub_child',
                  kind: 'subworkflow',
                  title: '嵌套构件子流程',
                  workflowRef: { workflowId: this.childWorkflowId, version: 1 },
                  ports: [],
                },
              ]
            : [
                { instanceId: 'step_1', kind: 'action', title: '初始步骤', ports: [] },
              ],
          relations: [],
          publicPorts: [],
          publishedVersions: [],
        };
        workflows.set(workflowId, state);

        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            workflow: {
              workflowId,
              projectId,
              title: body.title,
              draftRevision: 1,
              publishedVersions: [],
              createdAt: '2026-09-22T00:00:00Z',
              updatedAt: '2026-09-22T00:00:00Z',
            },
            draft: {
              workflowId,
              projectId,
              revision: 1,
              title: body.title,
              nodes: state.nodes,
              relations: [],
              publicPorts: [],
              updatedAt: '2026-09-22T00:00:00Z',
            },
          }),
        });
        return;
      }
      await route.continue();
    });

    // Mock individual workflow operations
    await page.route(/\/api\/v1\/design-workflows\/([^/?]+)(?:\/([^/?]+)(?:\/([^/?]+))?)?/, async (route, request) => {
      const url = new URL(request.url());
      const match = /\/api\/v1\/design-workflows\/([^/?]+)(?:\/([^/?]+)(?:\/([^/?]+))?)?/.exec(url.pathname);
      const workflowId = match?.[1]!;
      const action = match?.[2];
      const subAction = match?.[3];

      if (action === 'validate') {
        if (this.validateHandler) {
          const res = await this.validateHandler(workflowId);
          await route.fulfill({
            status: res.status,
            contentType: 'application/json',
            body: JSON.stringify(res.body),
          });
          return;
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            expandedNodeCount: 2,
            instancePaths: ['step_1', 'step_2'],
            executableRelations: [],
          }),
        });
        return;
      }

      if (action === 'publish') {
        const state = workflows.get(workflowId);
        if (state) {
          state.publishedVersions.push(1);
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              workflowId,
              projectId: state.projectId,
              version: 1,
              sourceRevision: state.revision,
              title: state.title,
              nodes: state.nodes,
              relations: state.relations,
              publicPorts: state.publicPorts,
              contentHash: 'sha256:' + '0'.repeat(64),
              publishedAt: '2026-09-22T00:00:00Z',
            }),
          });
          return;
        }
      }

      if (action === 'versions') {
        const state = workflows.get(workflowId);
        if (state) {
          const ver = Number(subAction) || 1;
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              workflowId,
              projectId: state.projectId,
              version: ver,
              sourceRevision: state.revision,
              title: state.title,
              nodes: state.nodes,
              relations: state.relations,
              publicPorts: state.publicPorts,
              contentHash: 'sha256:' + '0'.repeat(64),
              publishedAt: '2026-09-22T00:00:00Z',
            }),
          });
          return;
        }
      }

      if (request.method() === 'GET') {
        const state = workflows.get(workflowId);
        if (state) {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              workflow: {
                workflowId,
                projectId: state.projectId,
                title: state.title,
                draftRevision: state.revision,
                publishedVersions: state.publishedVersions,
                createdAt: '2026-09-22T00:00:00Z',
                updatedAt: '2026-09-22T00:00:00Z',
              },
              draft: {
                workflowId,
                projectId: state.projectId,
                revision: state.revision,
                title: state.title,
                nodes: state.nodes,
                relations: state.relations,
                publicPorts: state.publicPorts,
                updatedAt: '2026-09-22T00:00:00Z',
              },
            }),
          });
          return;
        }
      }

      if (request.method() === 'PATCH') {
        const state = workflows.get(workflowId);
        const update = request.postDataJSON() as any;
        if (state) {
          state.revision++;
          if (update.title) state.title = update.title;
          if (update.nodes) state.nodes = update.nodes;
          if (update.relations) state.relations = update.relations;
          if (update.publicPorts) state.publicPorts = update.publicPorts;
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              workflowId,
              revision: state.revision,
              title: state.title,
              nodes: state.nodes,
              relations: state.relations,
              publicPorts: state.publicPorts,
              updatedAt: '2026-09-22T00:00:00Z',
            }),
          });
          return;
        }
      }

      await route.continue();
    });
  }

  createSeedWorkflow(title: string, nodes: Array<{ instanceId: string; kind: string; title: string; ports: any[]; workflowRef?: any }>, publishedVersions: number[] = [], relations: any[] = [], projectId = 'proj-1'): string {
    const workflowId = 'wf-' + Math.random().toString(36).slice(2, 8);
    this.workflows.set(workflowId, {
      workflowId,
      projectId,
      title,
      revision: 1,
      nodes,
      relations,
      publicPorts: [],
      publishedVersions,
    });
    return workflowId;
  }

}

async function enterCanvasWorkspace(page: Page, name: string) {
  await openScenarioProject(page, name);
  await page.reload();
  await expect(page.getByRole('region', { name: '分层设计画布' })).toBeVisible();
}

test('1. 点击真实验证按钮显示成功反馈，可关闭，且请求仅为只读 validate', async ({ page }) => {
  const server = new WorkflowMockServer(page);
  await server.install();
  await enterCanvasWorkspace(page, 'E2E Validate Success');

  // Create workflow
  await canvasMenu(page, '新建工作流…');
  await page.getByRole('dialog').getByLabel('名称', { exact: true }).fill('通过测试流程');
  await page.getByRole('dialog').getByRole('button', { name: '确认', exact: true }).click();
  await expect(page.getByRole('navigation', { name: '画布层级' })).toContainText('通过测试流程');

  // Verify validate button exists and clear request log
  const validateBtn = page.getByRole('button', { name: '验证', exact: true });
  await expect(validateBtn).toBeVisible();
  server.requests.length = 0;

  // Click validate button
  await validateBtn.click();

  // Assert in-place success feedback in DOM
  const validationCard = page.locator('.design-workflow-validation.is-success');
  await expect(validationCard).toBeVisible();
  await expect(validationCard).toContainText('✓ 流程校验通过');
  await expect(validationCard).toContainText('展开节点数：2');

  // Verify request whitelist: zero write/run requests and exactly one validate GET was issued
  const validateRequests = server.requests.filter(r => r.url.endsWith('/validate'));
  expect(validateRequests).toHaveLength(1);
  expect(validateRequests[0]!.method).toBe('GET');
  const writeRequests = server.requests.filter(r => ['POST', 'PATCH', 'PUT', 'DELETE'].includes(r.method));
  expect(writeRequests).toHaveLength(0);

  // Assert dismiss button works
  await validationCard.getByRole('button', { name: '关闭校验结果' }).click();
  await expect(page.locator('.design-workflow-validation')).toHaveCount(0);
});

test('2. 真实嵌套（子流程）失败：实际父子定义读取与校验链产生错误，按结构化实例路径定位到嵌套步骤', async ({ page }) => {
  const server = new WorkflowMockServer(page);

  // 1. Construct child workflow definition with published version 1 and an internal dependency cycle
  const childWfId = server.createSeedWorkflow(
    '子流程构件',
    [
      { instanceId: 'child_step_1', kind: 'action', title: '构件生成', ports: [] },
      { instanceId: 'child_step_2', kind: 'action', title: '构件校验', ports: [] },
    ],
    [1],
    [
      { relationId: 'cycle_rel_1', kind: 'depends_on', source: { nodeId: 'child_step_1' }, target: { nodeId: 'child_step_2' } },
      { relationId: 'cycle_rel_2', kind: 'depends_on', source: { nodeId: 'child_step_2' }, target: { nodeId: 'child_step_1' } },
    ]
  );
  server.childWorkflowId = childWfId;

  // Only storage is mocked: the product validator loads exact references, expands
  // the child and detects its dependency cycle without test-specific graph logic.
  const versionReads: Array<{ workflowId: string; version: number }> = [];
  server.validateHandler = async (workflowId: string) => {
    const parent = server.workflows.get(workflowId)!;
    try {
      const body = validateWorkflow(parent as Parameters<typeof validateWorkflow>[0], ref => {
        versionReads.push({ ...ref });
        const child = server.workflows.get(ref.workflowId);
        if (!child || !child.publishedVersions.includes(ref.version)) {
          throw new CloudError(404, 'workflow_not_found', 'notFound', 'Workflow version not found.');
        }
        return {
          workflowId: child.workflowId, projectId: child.projectId,
          version: ref.version, sourceRevision: child.revision, title: child.title,
          nodes: child.nodes, relations: child.relations, publicPorts: child.publicPorts,
          contentHash: 'sha256:' + '0'.repeat(64), publishedAt: '2026-09-22T00:00:00Z',
        } as WorkflowVersion;
      });
      return { status: 200, body };
    } catch (error) {
      if (!(error instanceof CloudError)) throw error;
      return { status: error.status, body: error.error };
    }
  };

  await server.install();
  await enterCanvasWorkspace(page, 'E2E Subworkflow Failure');
  const projectId = new URLSearchParams(new URL(page.url()).hash.slice(1)).get('project')!;
  server.workflows.get(childWfId)!.projectId = projectId;

  // Create parent workflow via UI dialog so it mounts cleanly
  await canvasMenu(page, '新建工作流…');
  await page.getByRole('dialog').getByLabel('名称', { exact: true }).fill('嵌套父流程');
  await page.getByRole('dialog').getByRole('button', { name: '确认', exact: true }).click();
  await expect(page.getByRole('navigation', { name: '画布层级' })).toContainText('嵌套父流程');

  const validateBtn = page.getByRole('button', { name: '验证', exact: true });
  await expect(validateBtn).toBeVisible();
  // Wait for canvas layout placement to settle
  await page.waitForTimeout(200);
  server.requests.length = 0;

  // Click validate
  await validateBtn.click();

  // Assert failure card renders real nested validation error
  const failureCard = page.locator('.design-workflow-validation.is-failure');
  await expect(failureCard).toBeVisible();
  await expect(failureCard).toHaveAttribute('role', 'alert');
  await expect(failureCard).toContainText('✕ 流程校验失败');
  await expect(failureCard).toContainText('错误码：workflow_execution_cycle');
  expect(versionReads).toEqual([{ workflowId: childWfId, version: 1 }]);
  await expect(failureCard).toContainText('执行依赖形成了循环。');

  // The refusal's structured details name exactly the nested steps on the cycle (6.1): both are located by their
  // full instance path under the subworkflow instance, and nothing is inferred from the message.
  await expect(failureCard.locator('.design-validation-unlocated-note')).toHaveCount(0);
  const located = failureCard.getByRole('list', { name: '出错的步骤' }).getByRole('listitem');
  await expect(located).toHaveCount(2);
  await expect(located.nth(0)).toContainText('实例路径 sub_child / child_step_1');
  await expect(located.nth(1)).toContainText('实例路径 sub_child / child_step_2');
  await expect(page.locator('.design-validation-highlight-button')).toHaveCount(0);
  await expect(failureCard).not.toContainText('定位到相关节点');

  // Request whitelist check: zero write requests, exactly one validate GET
  const validateRequests = server.requests.filter(r => r.url.endsWith('/validate'));
  expect(validateRequests).toHaveLength(1);
  expect(validateRequests[0]!.method).toBe('GET');
  const writeRequests = server.requests.filter(r => ['POST', 'PATCH', 'PUT', 'DELETE'].includes(r.method));
  expect(writeRequests).toHaveLength(0);
});

test('3. 实例 ID 子串碰撞场景：不把 message 中的子串误判为节点关联', async ({ page }) => {
  const server = new WorkflowMockServer(page);
  server.validateHandler = async () => ({
    status: 400,
    body: {
      code: 'workflow_node_invalid',
      category: 'validation',
      message: 'Node step_10 has an invalid title.',
      retryPolicy: 'never',
      traceId: 'trace-col-1',
    },
  });
  await server.install();
  await enterCanvasWorkspace(page, 'E2E Substring Collision');

  await canvasMenu(page, '新建工作流…');
  await page.getByRole('dialog').getByLabel('名称', { exact: true }).fill('子串碰撞流程');
  await page.getByRole('dialog').getByRole('button', { name: '确认', exact: true }).click();

  // Click validate
  await page.getByRole('button', { name: '验证', exact: true }).click();

  const failureCard = page.locator('.design-workflow-validation.is-failure');
  await expect(failureCard).toBeVisible();
  await expect(failureCard).toContainText('错误码：workflow_node_invalid');
  await expect(failureCard).toContainText('Node step_10 has an invalid title.');

  // Proving no false association: displays unlocated note, no highlight buttons
  await expect(failureCard.locator('.design-validation-unlocated-note')).toHaveText('无法定位到具体节点');
  await expect(page.locator('.design-validation-highlight-button')).toHaveCount(0);
});

test('4. 保存后清空反馈：在编辑器执行真实保存动作后校验反馈自动移除', async ({ page }) => {
  const server = new WorkflowMockServer(page);
  await server.install();
  await enterCanvasWorkspace(page, 'E2E Clear on Save');

  await canvasMenu(page, '新建工作流…');
  await page.getByRole('dialog').getByLabel('名称', { exact: true }).fill('保存清空测试流程');
  await page.getByRole('dialog').getByRole('button', { name: '确认', exact: true }).click();

  // First trigger validation to show feedback
  await page.getByRole('button', { name: '验证', exact: true }).click();
  await expect(page.locator('.design-workflow-validation.is-success')).toBeVisible();

  // Perform real editor save action: click "＋ 设计动作" and confirm title in dialog
  await page.getByRole('button', { name: '＋ 设计动作', exact: true }).click();
  await page.getByRole('dialog').getByLabel('名称', { exact: true }).fill('新动作步骤');
  await page.getByRole('dialog').getByRole('button', { name: '确认', exact: true }).click();

  // Assert validation feedback is automatically cleared from the DOM through real component save path
  await expect(page.locator('.design-workflow-validation')).toHaveCount(0);
});

test('5. 并发保护：真实重复点击在请求在途时仅发起单次请求', async ({ page }) => {
  const server = new WorkflowMockServer(page);
  let finishValidate!: () => void;
  const validateGate = new Promise<void>(resolve => { finishValidate = resolve; });

  server.validateHandler = async () => {
    await validateGate;
    return {
      status: 200,
      body: {
        expandedNodeCount: 1,
        instancePaths: ['step_1'],
        executableRelations: [],
      },
    };
  };
  await server.install();
  await enterCanvasWorkspace(page, 'E2E Concurrency');

  await canvasMenu(page, '新建工作流…');
  await page.getByRole('dialog').getByLabel('名称', { exact: true }).fill('并发防重流程');
  await page.getByRole('dialog').getByRole('button', { name: '确认', exact: true }).click();

  const validateBtn = page.getByRole('button', { name: '验证', exact: true });
  await expect(validateBtn).toBeVisible();
  server.requests.length = 0;

  // First click initiates request
  await validateBtn.click();

  // Button is immediately disabled during in-flight validation
  await expect(validateBtn).toBeDisabled();

  // Attempt rapid duplicate clicks while busy (testing synchronous pending lock)
  await validateBtn.click({ force: true }).catch(() => {});
  await validateBtn.click({ force: true }).catch(() => {});

  // Release the server response
  finishValidate();

  // Wait for validation success feedback
  await expect(page.locator('.design-workflow-validation.is-success')).toBeVisible();
  await expect(validateBtn).toBeEnabled();

  // Assert that exactly ONE validate request was issued
  const validateCalls = server.requests.filter(r => r.url.endsWith('/validate'));
  expect(validateCalls).toHaveLength(1);
});

test('8. 同实例真实 effect 手动 cleanup/setup 重放后 live 恢复，验证可正常完成', async ({ page }) => {
  const server = new WorkflowMockServer(page);
  await server.install();
  await enterCanvasWorkspace(page, 'E2E StrictMode Effect Replay');

  await canvasMenu(page, '新建工作流…');
  await page.getByRole('dialog').getByLabel('名称', { exact: true }).fill('StrictMode流程');
  await page.getByRole('dialog').getByRole('button', { name: '确认', exact: true }).click();
  const validateBtn = page.getByRole('button', { name: '验证', exact: true });
  await expect(validateBtn).toBeVisible();

  // Manually replay the real effect (cleanup -> setup); React automatic StrictMode is not exercised on the mounted WorkflowEditor instance
  const replayResult = await page.evaluate(() => {
    const el = document.querySelector('.design-workflow-editor');
    const key = Object.keys(el).find(k => k.startsWith('__reactFiber'));
    if (!key) return { success: false, error: 'react fiber not found' };
    const fiber = (el as any)[key];
    const editorFiber = fiber?.return;
    if (!editorFiber) return { success: false, error: 'editorFiber not found' };

    let liveRefHook: any = null;
    let effectHook: any = null;
    let hook = editorFiber.memoizedState;
    while (hook) {
      if (hook.memoizedState && typeof hook.memoizedState === 'object' && 'current' in hook.memoizedState && hook.memoizedState.current === true && !liveRefHook) {
        liveRefHook = hook;
      }
      if (hook.memoizedState && typeof hook.memoizedState === 'object' && typeof hook.memoizedState.create === 'function') {
        const hasDestroy = typeof hook.memoizedState.destroy === 'function' || (hook.memoizedState.inst && typeof hook.memoizedState.inst.destroy === 'function');
        if (hasDestroy) {
          effectHook = hook;
        }
      }
      hook = hook.next;
    }

    if (!liveRefHook || !effectHook) {
      return { success: false, error: 'liveRef or effect hook not found', liveFound: !!liveRefHook, effectFound: !!effectHook };
    }

    const beforeReplay = liveRefHook.memoizedState.current; // should be true

    // Manually replay on the same component instance:
    // 1. Invoke cleanup
    const destroyFn = effectHook.memoizedState.inst?.destroy ?? effectHook.memoizedState.destroy;
    destroyFn();
    const duringCleanup = liveRefHook.memoizedState.current; // should be false

    // 2. Invoke setup again (which must restore live.current = true)
    const newDestroy = effectHook.memoizedState.create();
    if (effectHook.memoizedState.inst) {
      effectHook.memoizedState.inst.destroy = newDestroy;
    } else {
      effectHook.memoizedState.destroy = newDestroy;
    }
    const afterReplay = liveRefHook.memoizedState.current; // must be true

    return {
      success: true,
      beforeReplay,
      duringCleanup,
      afterReplay,
    };
  });
  expect(replayResult.success).toBe(true);
  expect(replayResult.beforeReplay).toBe(true);
  expect(replayResult.duringCleanup).toBe(false);
  expect(replayResult.afterReplay).toBe(true);

  // Clear request log before clicking validate
  server.requests.length = 0;

  // Trigger validation after manual effect replay
  await validateBtn.click();

  // Assert that validation succeeds and feedback is displayed in DOM
  const validationCard = page.locator('.design-workflow-validation.is-success');
  await expect(validationCard).toBeVisible();
  await expect(validationCard).toContainText('✓ 流程校验通过');
  await expect(validateBtn).toBeEnabled();

  // Verify that exactly 1 validate GET request was issued
  const validateCalls = server.requests.filter(r => r.url.endsWith('/validate'));
  expect(validateCalls).toHaveLength(1);
});

// ---------------------------------------------------------------------------------------------
// Read-only published versions, unmount safety and viewport persistence on the canvas.
// Rewritten for the single canvas workspace (canvas-centered workbench 9.10): workflows are
// created from the canvas menu, entered by double-clicking their card, left through the
// breadcrumb's area button and searched in the “查找与关系” drawer.
// ---------------------------------------------------------------------------------------------

const MUTATING = ['POST', 'PATCH', 'PUT', 'DELETE'];
const breadcrumb = (page: Page) => page.getByRole('navigation', { name: '画布层级' });

async function createWorkflowFromMenu(page: Page, title: string): Promise<void> {
  await canvasMenu(page, '新建工作流…');
  await page.getByRole('dialog').getByLabel('名称', { exact: true }).fill(title);
  await page.getByRole('dialog').getByRole('button', { name: '确认', exact: true }).click();
}

/** The breadcrumb's area button returns to the task area's root canvas. */
async function backToAreaRoot(page: Page): Promise<void> {
  const crumbs = breadcrumb(page).locator('.breadcrumb-item-btn');
  await crumbs.first().click();
  await expect(crumbs).toHaveCount(0);
}

async function enterWorkflowCard(page: Page, title: string): Promise<void> {
  await page.locator('.design-resource-card').filter({ hasText: title }).locator('header').dblclick();
  await expect(breadcrumb(page)).toContainText(title);
}

const readViewport = (page: Page) => page.locator('.react-flow__viewport').evaluate(el => {
  const transform = new DOMMatrixReadOnly((el as HTMLElement).style.transform);
  return { x: transform.e, y: transform.f, zoom: transform.a };
});

/** Resolves once the viewport transform has not changed for several consecutive animation frames. */
async function settledViewport(page: Page) {
  await page.locator('.react-flow__viewport').evaluate(el => new Promise<void>(resolve => {
    let last = '', stable = 0;
    const tick = () => { const now = (el as HTMLElement).style.transform; stable = now === last ? stable + 1 : 0; last = now; if (stable >= 5) resolve(); else requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  }));
  return readViewport(page);
}

const workflowViewportWrites = (server: WorkflowMockServer) => server.requests.filter(r => r.method === 'PATCH'
  && new URL(r.url).pathname === '/api/v1/task-areas/area-mock-1'
  && r.postData.workflowLayouts?.some((layout: any) => layout.viewport));

test('只读发布版本：资源链接进入已发布版本，不渲染验证与编辑控件，且零验证请求、零写请求', async ({ page }) => {
  const server = new WorkflowMockServer(page);
  await server.install();
  await enterCanvasWorkspace(page, 'E2E Readonly Version');
  const hashParams = new URLSearchParams(new URL(page.url()).hash.replace(/^#/, ''));
  const projectId = hashParams.get('project')!, boardId = hashParams.get('board')!;
  expect(projectId).toBeTruthy(); expect(boardId).toBeTruthy();
  const publishedWfId = server.createSeedWorkflow('已发布标准流程', [
    { instanceId: 'step_1', kind: 'action', title: '初始步骤', ports: [] },
  ], [1], [], projectId);
  const link = { projectId, boardId, resourceKind: 'workflow' as const, resourceId: publishedWfId, version: 1, instancePath: [] as string[] };
  const targetUrl = new URL(page.url());
  targetUrl.searchParams.set('canvasResource', JSON.stringify(link));

  server.requests.length = 0;
  await page.evaluate(href => { history.pushState(null, '', href); window.dispatchEvent(new PopStateEvent('popstate')); }, targetUrl.href);

  // The breadcrumb names the exact published version the canvas is showing.
  await expect(breadcrumb(page).locator('[aria-current="location"]')).toHaveText('› 已发布标准流程 · v1');
  await expect(page.locator('.react-flow__node').filter({ hasText: '初始步骤' })).toBeVisible();
  // A published version has no editor: no validation, publishing or authoring controls.
  await expect(page.locator('.design-workflow-editor')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '验证', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '保存为版本', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '＋ 设计动作', exact: true })).toHaveCount(0);
  await expect(page.locator('.design-workflow-validation')).toHaveCount(0);
  // The canvas menu offers the version link rather than a draft link.
  await canvasMenu(page, '复制版本链接');
  await expect(page.locator('.design-toast')).toHaveText(/已复制工作流链接|无法写入剪贴板/);
  await settledViewport(page);

  // Resource-link resolution is the only POST; nothing validates or writes.
  expect(server.requests.filter(r => r.url.endsWith('/validate'))).toHaveLength(0);
  const mutating = server.requests.filter(r => MUTATING.includes(r.method));
  const resolves = mutating.filter(r => r.method === 'POST' && new URL(r.url).pathname === '/api/v1/design-resource-links/resolve');
  expect(resolves).toHaveLength(1);
  expect(resolves[0]!.postData).toEqual(link);
  expect(mutating.filter(r => !resolves.includes(r))).toEqual([]);
  expect(server.pageErrors).toEqual([]);
});

// Capture the mounted editor's in-flight ref before unmount. Only validate's finally clears it,
// so waiting on it proves the client finished handling the late response.
async function observeValidationCompletion(page: Page) {
  const pending = await page.evaluateHandle(() => {
    const el = document.querySelector('.design-workflow-editor')!;
    const key = Object.keys(el).find(k => k.startsWith('__reactFiber'))!;
    let hook = (el as any)[key].return.memoizedState;
    const booleanRefs: Array<{ current: boolean }> = [];
    while (hook) {
      const state = hook.memoizedState;
      if (state && typeof state === 'object' && !Array.isArray(state) && Object.keys(state).length === 1 && typeof state.current === 'boolean') booleanRefs.push(state);
      hook = hook.next;
    }
    // WorkflowEditor keeps exactly two boolean refs: live (mounted) and pending (in flight).
    if (booleanRefs.length !== 2 || !booleanRefs.every(ref => ref.current)) throw new Error('Expected live and in-flight pending refs on WorkflowEditor');
    return booleanRefs[1]!;
  });
  return async () => {
    await page.waitForFunction(ref => ref.current === false, pending);
    await pending.dispose();
  };
}

for (const outcome of ['success', 'failure'] as const) {
  test(`${outcome === 'success' ? '6' : '7'}. 客户端生命周期保证：验证在途时离开流程，${outcome === 'success' ? '成功' : '失败'}结局不更新已卸载组件且无控制台异常`, async ({ page }) => {
    const server = new WorkflowMockServer(page);
    let finishValidate!: () => void;
    const validateGate = new Promise<void>(resolve => { finishValidate = resolve; });
    server.validateHandler = async () => {
      await validateGate;
      return outcome === 'success'
        ? { status: 200, body: { expandedNodeCount: 1, instancePaths: ['step_1'], executableRelations: [] } }
        : { status: 400, body: { code: 'workflow_depth_exceeded', category: 'validation', message: 'Workflow nesting exceeds 16 levels.', retryPolicy: 'never', traceId: 'trace-depth' } };
    };
    await server.install();
    await enterCanvasWorkspace(page, `E2E Unmount ${outcome}`);
    const title = outcome === 'success' ? '卸载测试流程A' : '卸载测试流程B';
    await createWorkflowFromMenu(page, title);

    const validateBtn = page.getByRole('button', { name: '验证', exact: true });
    await expect(validateBtn).toBeVisible();
    await validateBtn.click();
    await expect(validateBtn).toBeDisabled();
    const waitForClientCompletion = await observeValidationCompletion(page);

    // Leave the workflow while the validation is still in flight: the editor unmounts.
    await backToAreaRoot(page);
    await expect(page.locator('.design-workflow-editor')).toHaveCount(0);

    const responsePromise = page.waitForResponse(r => r.url().endsWith('/validate'));
    finishValidate();
    expect((await responsePromise).status()).toBe(outcome === 'success' ? 200 : 400);
    await waitForClientCompletion();

    // The late result never renders anywhere, and nothing threw on the unmounted editor.
    await expect(page.locator('.design-workflow-validation')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText(outcome === 'success' ? '✓ 流程校验通过' : '✕ 流程校验失败');
    await expect(page.locator('body')).not.toContainText(outcome === 'success' ? '展开节点数' : '错误码：workflow_depth_exceeded');
    expect(server.pageErrors).toEqual([]);
    expect(server.consoleErrors.filter(e => !e.includes('400'))).toEqual([]);

    // Re-entering presents a clean, idle editor.
    await enterWorkflowCard(page, title);
    await expect(validateBtn).toBeEnabled();
    await expect(page.locator('.design-workflow-validation')).toHaveCount(0);
  });
}

test('进入流程的 fitView 零写，用户主动平移与滚轮缩放持久化流程视口', async ({ page }) => {
  const server = new WorkflowMockServer(page);
  await server.install();
  await enterCanvasWorkspace(page, 'E2E Viewport Persistence');
  await createWorkflowFromMenu(page, '视口回归流程');
  await expect(page.getByRole('button', { name: '验证', exact: true })).toBeVisible();
  await backToAreaRoot(page);
  await expect(page.locator('.design-resource-card').filter({ hasText: '视口回归流程' })).toBeVisible();
  await settledViewport(page);
  await expect(page.locator('.design-save-state')).toHaveText('已保存');

  // Entering fits the view programmatically: that is navigation, not a user change, so nothing is saved.
  server.requests.length = 0;
  await enterWorkflowCard(page, '视口回归流程');
  await expect(page.getByRole('button', { name: '验证', exact: true })).toBeVisible();
  await expect(page.locator('.react-flow__node').first()).toBeVisible();
  await settledViewport(page);
  expect(server.requests.filter(r => MUTATING.includes(r.method))).toEqual([]);

  // A user pan (middle button; a left drag on empty canvas box-selects) saves exactly the viewport the canvas now shows.
  const point = (await emptyPanePoint(page))!;
  expect(point, 'an empty canvas point to pan from').toBeTruthy();
  await page.mouse.move(point.x, point.y);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(point.x - 80, point.y + 50, { steps: 8 });
  await page.mouse.up({ button: 'middle' });
  await expect.poll(() => workflowViewportWrites(server).length).toBe(1);
  const panned = await settledViewport(page);
  const persistedPan = workflowViewportWrites(server)[0]!.postData.workflowLayouts.find((layout: any) => layout.viewport).viewport;
  for (const axis of ['x', 'y', 'zoom'] as const) expect(persistedPan[axis]).toBeCloseTo(panned[axis], axis === 'zoom' ? 5 : 2);

  // A wheel zoom (Ctrl+wheel, as a trackpad pinch; a plain wheel pans) saves the new viewport too.
  await page.mouse.move(point.x - 80, point.y + 50);
  await page.keyboard.down('Control'); await page.mouse.wheel(0, 180); await page.keyboard.up('Control');
  await expect.poll(() => workflowViewportWrites(server).length).toBe(2);
  const zoomed = await settledViewport(page);
  const persistedZoom = workflowViewportWrites(server)[1]!.postData.workflowLayouts.find((layout: any) => layout.viewport).viewport;
  expect(persistedZoom.zoom).toBeLessThan(persistedPan.zoom);
  for (const axis of ['x', 'y', 'zoom'] as const) expect(persistedZoom[axis]).toBeCloseTo(zoomed[axis], axis === 'zoom' ? 5 : 2);
  expect(server.pageErrors).toEqual([]);
});

interface EmptyRootFitWriteStats { total: number; creationSaves: number; viewportSaves: number; otherSaves: number }

/**
 * An empty root canvas has nothing to fit. Activating fit there must not leave behind an intent to
 * save the viewport that a later programmatic move (entering a new workflow, returning, locating a
 * search result) would then persist.
 */
async function runEmptyRootFitLeakScenario(page: Page, clickEmptyFit: boolean): Promise<EmptyRootFitWriteStats> {
  const server = new WorkflowMockServer(page);
  await server.install();
  await enterCanvasWorkspace(page, clickEmptyFit ? 'E2E Empty Fit Intent' : 'E2E Empty Fit Control');
  await expect(page.locator('.react-flow__node')).toHaveCount(0);
  const writeStart = server.taskAreaWrites.length;
  if (clickEmptyFit) {
    const before = await settledViewport(page);
    await page.locator('.react-flow__controls-fitview').click();
    expect(await settledViewport(page)).toEqual(before);
  }

  const title = `视口意图空流程-${clickEmptyFit ? '泄漏场景' : '对照组'}`;
  const creationSave = server.holdNextTaskAreaPatch();
  await createWorkflowFromMenu(page, title);
  await creationSave.entered;
  try {
    // The placement shows optimistically while its save is still in flight; the flow is not entered yet.
    await expect(page.locator('.react-flow__node').filter({ hasText: title })).toBeVisible();
    await expect(page.getByRole('button', { name: '验证', exact: true })).toHaveCount(0);
    await expect(page.locator('.design-save-state')).toHaveText('保存中…');
    expect(server.taskAreaWrites.slice(writeStart)).toEqual([{ placementChanged: true, viewportChanged: false }]);
  } finally {
    creationSave.release();
  }
  await expect(page.getByRole('button', { name: '验证', exact: true })).toBeVisible();
  await expect(page.locator('.react-flow__node')).toHaveCount(0);
  await settledViewport(page);

  await backToAreaRoot(page);
  const rootNode = page.locator('.react-flow__node').filter({ hasText: title });
  await expect(rootNode).toBeVisible();
  const before = await settledViewport(page);

  // Locating the only match selects it and pans there programmatically.
  await canvasMenu(page, '查找与关系…');
  const search = page.getByRole('searchbox', { name: '搜索当前层级', exact: true });
  await search.fill(title);
  await expect(page.getByRole('list', { name: '画布搜索结果', exact: true }).getByRole('button')).toHaveCount(1);
  await search.press('Enter');
  await expect(rootNode).toHaveClass(/selected/);
  await expect.poll(() => readViewport(page)).not.toEqual(before);
  await settledViewport(page);
  await expect(page.locator('.design-save-state')).toHaveText('已保存');

  expect(server.pageErrors).toEqual([]);
  const writes = server.taskAreaWrites.slice(writeStart);
  const creationSaves = writes.filter(write => write.placementChanged && !write.viewportChanged).length;
  const viewportSaves = writes.filter(write => write.viewportChanged).length;
  return { total: writes.length, creationSaves, viewportSaves, otherSaves: writes.length - creationSaves - viewportSaves };
}

test('空根画布适配 → 新建空流程 → 返回 → 搜索定位：不新增视口保存', async ({ page }) => {
  expect(await runEmptyRootFitLeakScenario(page, true)).toEqual({ total: 1, creationSaves: 1, viewportSaves: 0, otherSaves: 0 });
});

test('空根画布未适配对照组：相同空流程往返与搜索定位同样零视口保存', async ({ page }) => {
  expect(await runEmptyRootFitLeakScenario(page, false)).toEqual({ total: 1, creationSaves: 1, viewportSaves: 0, otherSaves: 0 });
});

test('空根适配实验组与对照组：创建保存各一次，额外视口保存累计差值为零', async ({ browser }) => {
  const experimentPage = await browser.newPage();
  const controlPage = await browser.newPage();
  try {
    const experiment = await runEmptyRootFitLeakScenario(experimentPage, true);
    const control = await runEmptyRootFitLeakScenario(controlPage, false);
    expect(experiment.creationSaves).toBe(1);
    expect(control.creationSaves).toBe(1);
    expect(experiment.viewportSaves - control.viewportSaves).toBe(0);
    expect(experiment.otherSaves + control.otherSaves).toBe(0);
  } finally {
    await experimentPage.close();
    await controlPage.close();
  }
});

type ControlsActivation = 'mouse' | 'Enter' | 'Space';

async function runControlsViewportPersistenceScenario(page: Page, activation: ControlsActivation, cpuThrottleRate?: number): Promise<void> {
  const server = new WorkflowMockServer(page);
  await server.install();
  await enterCanvasWorkspace(page, `E2E Controls ${activation}${cpuThrottleRate ? ` ${cpuThrottleRate}x` : ''}`);
  await createWorkflowFromMenu(page, 'Controls视口流程');
  await expect(page.getByRole('button', { name: '验证', exact: true })).toBeVisible();
  await expect(page.locator('.react-flow__node').first()).toBeVisible();
  await settledViewport(page);
  await expect(page.locator('.design-save-state')).toHaveText('已保存');
  server.requests.length = 0;
  const cdp = cpuThrottleRate ? await page.context().newCDPSession(page) : undefined;
  if (cdp) await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpuThrottleRate ?? 1 });
  try {
    // Start with zoom-out: the initial fit can already be at the maximum zoom. Zooming out twice and
    // in once leaves the view off its fit, so the final fit is a real change that must be saved.
    for (const [index, control] of ['zoomout', 'zoomout', 'zoomin', 'fitview'].entries()) {
      const before = await settledViewport(page);
      const button = page.locator(`.react-flow__controls-${control}`);
      await expect(button).toBeEnabled();
      const saved = page.waitForResponse(r => r.request().method() === 'PATCH' && new URL(r.url()).pathname === '/api/v1/task-areas/area-mock-1');
      if (activation === 'mouse') await button.click();
      else { await button.focus(); await button.press(activation); }
      await expect.poll(() => workflowViewportWrites(server).length).toBe(index + 1);
      expect((await saved).ok()).toBe(true);
      const after = await settledViewport(page);
      expect(after).not.toEqual(before);
      const persisted = workflowViewportWrites(server)[index]!.postData.workflowLayouts.find((layout: any) => layout.viewport).viewport;
      // CSS transform serialization rounds coordinates; allow less than 0.005px.
      for (const axis of ['x', 'y', 'zoom'] as const) expect(persisted[axis]).toBeCloseTo(after[axis], axis === 'zoom' ? 5 : 2);
      if (control === 'zoomout') expect(after.zoom).toBeLessThan(before.zoom);
      if (control === 'zoomin') expect(after.zoom).toBeGreaterThan(before.zoom);
    }
    // Programmatic navigation never inherits authority from a completed Controls action.
    server.requests.length = 0;
    await backToAreaRoot(page);
    await enterWorkflowCard(page, 'Controls视口流程');
    await expect(page.getByRole('button', { name: '验证', exact: true })).toBeVisible();
    await settledViewport(page);
    expect(server.requests.filter(r => MUTATING.includes(r.method))).toEqual([]);
    expect(server.pageErrors).toEqual([]);
  } finally {
    if (cdp) {
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
      await cdp.detach();
    }
  }
}

for (const activation of ['mouse', 'Enter', 'Space'] as const) {
  test(`Controls ${activation}：放大、缩小、适配均持久化，重新导航仍零写`, async ({ page }) => {
    await runControlsViewportPersistenceScenario(page, activation);
  });

  test(`Controls ${activation}：6x CPU 节流下放大、缩小、适配均持久化`, async ({ page }) => {
    await runControlsViewportPersistenceScenario(page, activation, 6);
  });
}
