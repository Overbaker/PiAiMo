// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { chromium } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { AiMoSessionService } from '../apps/cloud/src/sessions.js';
import { CloudHttp } from '../apps/cloud/src/http.js';
import { credentialHash } from '../apps/cloud/src/auth.js';
import { id, fail } from '../apps/cloud/src/store.js';

const directory = mkdtempSync(join(tmpdir(), 'experience-ui-')), url = 'http://127.0.0.1:39192';
const sourceRef = { id: 'source-fixture', revision: 1, hash: 'a'.repeat(64) };
let memory = { id: id(), revision: 1, kind: 'case', state: 'candidate', abstract: '保留数据树空分支', overview: '使用 Tree Access。', body: '先设置树访问，再解算。', decision: 'qualified', pinned: false, sourceRefs: [sourceRef] };
const history = [structuredClone(memory)]; let enabled = true, autoPublish = true, consolidate = false;
const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: url, accounts: [{ principalId: 'memory-ui', accountName: 'memory-ui', displayName: 'Memory UI', credentialHash: credentialHash('fixture') }],
  learningFactory: () => ({ capture() {}, attach() {}, wrapStream(_r, s) { return s; }, async context() { return undefined; }, tools() { return []; }, async close() {},
    async call(actor, projectId, method, raw) {
      service.auth.authorize(actor, projectId); const args = raw as Record<string, unknown>;
      if (method === 'state') return { ready: true, mode: 'active', requestedEnabled: enabled, model: { provider: 'fixture', id: 'fast' }, policy: { autoPublish, consolidate } };
      if (method === 'policy') { enabled = Boolean(args.enabled); autoPublish = Boolean(args.autoPublish); consolidate = Boolean(args.consolidate); return {}; }
      if (method === 'list') return { items: [memory], cursor: null };
      if (method === 'jobs') return { items: [{ state: 'proposed', attempts: [{ usage: { cost: 0.002 } }] }] };
      if (method === 'read') return memory;
      if (method === 'history') return history;
      if (method === 'source') return { text: '真实来源占位 <script>window.bad=1</script>' };
      if (method === 'mutate') {
        if (args.expected !== memory.revision) fail(409, 'revision_conflict', 'conflict', 'Experience changed; refresh before retrying.');
        const states: Record<string, string> = { publish: 'published', archive: 'archived', restore: 'candidate', reject: 'rejected' };
        memory = { ...memory, revision: memory.revision + 1, state: states[String(args.action)] ?? memory.state, pinned: args.action === 'pin' ? true : args.action === 'unpin' ? false : memory.pinned };
        history.push(structuredClone(memory)); return memory;
      }
      if (method === 'rollback') { memory = { ...history.find(v => v.revision === args.revision)!, revision: memory.revision + 1, state: 'candidate' }; history.push(structuredClone(memory)); return memory; }
      return {};
    } }) });
const http = new CloudHttp(service, { publicUrl: url, webRoot: resolve('apps/web/dist') });
const login = service.auth.login('memory-ui', 'fixture'), actor = service.auth.authenticate('aimo_session=' + login.sessionId, undefined);
const project = service.createProject(actor, 'Memory UI fixture'); service.createConversation(actor, project.projectId, { title: 'Memory' });
await http.listen(39192);
const browser = await chromium.launch({ headless: true, args: ['--disable-dev-shm-usage'] });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } }); const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(url); await page.getByLabel('账号', { exact: true }).fill('memory-ui'); await page.getByLabel('密码', { exact: true }).fill('fixture'); await page.getByRole('button', { name: '进入工作台 →' }).click();
  await page.getByRole('button', { name: '经验', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '本项目 · 我的经验' });
  await dialog.getByText('保留数据树空分支', { exact: true }).waitFor();
  await dialog.getByRole('button', { name: '发布', exact: true }).click(); await dialog.getByText(/已发布 · v2/).waitFor();
  await dialog.getByRole('button', { name: '固定', exact: true }).click(); await dialog.getByText(/已固定/).waitFor();
  await dialog.getByRole('button', { name: '归档', exact: true }).click(); await dialog.getByText(/已归档 · v4/).waitFor();
  await dialog.getByRole('button', { name: '恢复为候选' }).click(); await dialog.getByText(/待核验 · v5/).waitFor();
  await dialog.getByRole('button', { name: '来源与版本' }).click();
  const detail = page.getByRole('dialog', { name: '经验来源与版本' }); await detail.getByText(/先设置树访问/).waitFor();
  await detail.getByRole('button', { name: /source-fixt/ }).click();
  const source = page.getByRole('dialog', { name: '来源内容' }); await source.getByText(/<script>/).waitFor();
  if (await page.evaluate(() => (window as unknown as { bad?: unknown }).bad)) throw new Error('source HTML executed');
  await source.getByRole('button', { name: '×' }).click(); await detail.getByRole('button', { name: '回滚为候选' }).first().click();
  await dialog.getByText(/待核验 · v6/).waitFor();
  await dialog.getByLabel('后台学习', { exact: true }).uncheck();
  await dialog.getByRole('button', { name: '×' }).click();
  const loaded = page.waitForResponse(response => response.url().endsWith('/experience') && response.request().postDataJSON()?.method === 'jobs');
  await page.getByRole('button', { name: '经验', exact: true }).click(); await loaded;
  await dialog.getByText(/估算/).waitFor();
  memory = { ...memory, revision: memory.revision + 1 };
  await dialog.getByRole('button', { name: '发布', exact: true }).click(); await dialog.getByText(/refresh before retrying/).waitFor();
  await page.reload(); await page.getByRole('button', { name: '经验', exact: true }).click();
  await page.getByRole('dialog', { name: '本项目 · 我的经验' }).getByText('保留数据树空分支', { exact: true }).waitFor();
  if (errors.length) throw new Error(errors.join('\n'));
  console.log(JSON.stringify({ fixture: true, publish: true, pin: true, archive: true, restore: true, sourceEscaped: true, rollback: true, conflict: true, reload: true, enabled, pageErrors: errors }));
} finally { await browser.close(); await http.close(); rmSync(directory, { recursive: true, force: true }); }
