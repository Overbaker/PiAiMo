// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Device, LocalAgentInventory, LocalAgentJob, ScopedMcpServer } from '@aimo/contracts/web';
import { localWorkspaceBlocked, scopedServers } from '../src/design-canvas/agent-execution-scope.js';
import { LocalAgentJobView } from '../src/design-canvas/local-agent-jobs.js';

const device = { deviceId: 'd', connectionState: 'online' } as Device;
const inventory = (): LocalAgentInventory => ({ deviceId: 'd', runtime: { available: true, sandbox: 'docker', protocolVersion: 2, mode: 'tool-executor', piVersion: '1.3.0' }, workspaces: [{ workspaceId: 'w', deviceId: 'd', label: 'Project', enabled: true, readOnly: true, revision: 4, availability: 'available' }], servers: [] });
test('workspace availability fails closed for missing sandbox, offline, wrong device, revoked grant and stale revision', () => {
  assert.equal(localWorkspaceBlocked(inventory(), device, 'w', 4), undefined);
  assert.match(localWorkspaceBlocked(undefined, device, 'w')!, /尚未确认/);
  assert.match(localWorkspaceBlocked(inventory(), { ...device, connectionState: 'offline' }, 'w')!, /离线/);
  const unavailable = inventory(); unavailable.runtime.available = false; unavailable.runtime.reason = 'docker_missing';
  assert.match(localWorkspaceBlocked(unavailable, device, 'w')!, /docker_missing/);
  assert.ok(localWorkspaceBlocked({ ...inventory(), deviceId: 'other' }, device, 'w'));
  const revoked = inventory(); revoked.workspaces[0]!.availability = 'revoked';
  assert.ok(localWorkspaceBlocked(revoked, device, 'w'));
  assert.match(localWorkspaceBlocked(inventory(), device, 'w', 3)!, /授权已变化/);
  assert.ok(localWorkspaceBlocked(inventory(), device, 'same-name-other-id'));
});
test('cloud MCP registrations remain available with local tools while another device is excluded', () => {
  const common = { serverId: 'same', name: 'Tools', enabled: true, revision: 1, status: 'configured' as const };
  const servers: ScopedMcpServer[] = [{ ...common, location: 'cloud' }, { ...common, location: 'connector', deviceId: 'd' }, { ...common, location: 'connector', deviceId: 'other' }];
  assert.deepEqual(scopedServers(servers, { location: 'cloud' }), [servers[0]]);
  assert.deepEqual(scopedServers(servers, { location: 'connector', deviceId: 'd', workspaceId: 'w', grantRevision: 1 }), [servers[0], servers[1]]);
});
const job = (): LocalAgentJob => ({ jobId: 'j', parentRunId: 'r', deviceId: 'd', workspaceId: 'w', revision: 2, phase: 'terminal', outcome: 'succeeded', eventSequence: 4, scopeDigest: 'frozen-digest', runtimeVersion: '1.3.0', outputs: [{ relativePath: 'result.json', size: 120, sha256: 'sha256:' + 'a'.repeat(64) }] });
test('job card distinguishes execution success, device-only output and frozen provenance from constraint satisfaction', () => {
  const html = renderToStaticMarkup(React.createElement(LocalAgentJobView, { job: job(), onCancel() {} }));
  for (const text of ['执行完成不代表设计条件满足', '仅设备保存', 'result.json', 'frozen-digest', '执行器 1.3.0', '任务 r', '工具调用 j']) assert.ok(html.includes(text), text);
  assert.ok(!html.includes('取消本地工具调用'));
});
test('unknown jobs remain unknown and active cancellation is never rendered as confirmed cancellation', () => {
  const unknown = renderToStaticMarkup(React.createElement(LocalAgentJobView, { job: { ...job(), outcome: 'unknown' }, onCancel() {} }));
  assert.ok(unknown.includes('结果未知')); assert.ok(!unknown.includes('执行完成不代表'));
  const active = renderToStaticMarkup(React.createElement(LocalAgentJobView, { job: { ...job(), phase: 'running', outcome: null }, cancelling: true, onCancel() {} }));
  assert.ok(active.includes('取消请求待确认')); assert.ok(!active.includes('已取消'));
});

test('legacy local agent runtimes cannot be selected as cloud-owned tool executors', () => {
  const legacy = inventory();
  legacy.runtime = { ...legacy.runtime, protocolVersion: 1 } as unknown as LocalAgentInventory['runtime'];
  assert.match(localWorkspaceBlocked(legacy, device, 'w')!, /协议不兼容/);
  const independentLoop = inventory();
  independentLoop.runtime = { ...independentLoop.runtime, mode: 'agent-loop' } as unknown as LocalAgentInventory['runtime'];
  assert.match(localWorkspaceBlocked(independentLoop, device, 'w')!, /协议不兼容/);
});
test('device disconnect preserves cloud conversation identity and scope instead of implying migration', () => {
  const prior = inventory();
  assert.match(localWorkspaceBlocked(prior, { ...device, connectionState: 'offline' }, 'w', 4)!, /云端对话与已保存范围保留/);
  assert.equal(prior.workspaces[0]!.revision, 4);
  const html = renderToStaticMarkup(React.createElement(LocalAgentJobView, { job: { ...job(), outcome: 'interrupted' }, onCancel() {} }));
  for (const text of ['本地工具', '云端任务 r', '工具调用 j', '执行中断', 'frozen-digest']) assert.ok(html.includes(text), text);
  assert.ok(!html.includes('本地 Pi'));
});
