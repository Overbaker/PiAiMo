// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  allowedLocalToolKinds, LOCAL_TOOL_KINDS,
  type LocalAgentRuntime, type LocalAgentStart,
} from '@aimo/contracts/executor';
import { LocalAgentConfig, localServerId, type RuntimePin } from '../src/local-agent/config.js';
import { LocalAgentBroker } from '../src/local-agent/broker.js';
import { PI_VERSION, type SandboxBackend, type WorkerProcess } from '../src/local-agent/sandbox.js';

class FakeSandbox implements SandboxBackend {
  launches = 0;
  constructor(private readonly runtime: LocalAgentRuntime) {}
  pin(configured?: RuntimePin) { return configured; }
  async probe() { return structuredClone(this.runtime); }
  async stopContainer() { return true; }
  start(): WorkerProcess {
    this.launches++;
    return { send: () => {}, stop: async () => true, exited: new Promise(() => {}) };
  }
}

function setup(root: string, readOnly: boolean) {
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const config = new LocalAgentConfig(join(root, 'state', 'local-agent'), []);
  const owner = { principalId: 'owner', projectId: 'project', deviceId: 'device' };
  const grant = config.grant(workspace, 'PBT', readOnly, owner);
  config.setRuntime({
    image: 'sha256:' + 'a'.repeat(64), piVersion: PI_VERSION,
    protocolVersion: 2, validatedAt: '2026-10-23T00:00:00.000Z',
  });
  // A stdio grant keeps MCP admission valid without making a network request.
  const server = config.addMcp('test', 'node', ['unused.mjs'], [grant.id]);
  const serverId = localServerId('device', server.id);
  const scope: LocalAgentStart['scope'] = {
    ...owner, conversationId: 'conversation', parentRunId: 'parent-run',
    workspaceId: grant.id, grantRevision: grant.revision, readOnly,
    workingSetRevision: 1, targets: [], mcpServerIds: [serverId],
    mcpServerRevisions: { [serverId]: server.revision }, runtimeVersion: PI_VERSION,
    durableTaskId: 'task', durableCallId: 'call',
    deadlineUtc: new Date(Date.now() + 60_000).toISOString(),
  };
  const operations: LocalAgentStart['operation'][] = [
    { kind: 'read', arguments: { path: 'result.txt' } },
    { kind: 'write', arguments: { path: 'result.txt', content: 'value' } },
    { kind: 'edit', arguments: { path: 'result.txt', edits: [{ oldText: 'a', newText: 'b' }] } },
    { kind: 'bash', arguments: { command: 'echo test' } },
    { kind: 'powershell', arguments: { command: 'Write-Output test' } },
    { kind: 'mcp_list', serverId, arguments: {} },
    { kind: 'mcp_call', serverId, arguments: { toolName: 'echo', arguments: {} } },
    { kind: 'grep', arguments: { pattern: 'value' } },
    { kind: 'find', arguments: { pattern: '*.txt' } },
    { kind: 'ls', arguments: {} },
  ];
  return { config, scope, operations };
}

test('P2 broker admission agrees with the shared Cloud capability predicate', async () => {
  const advertised = fc.option(
    fc.subarray([...LOCAL_TOOL_KINDS], { minLength: 1 }),
    { nil: undefined },
  );
  await fc.assert(fc.asyncProperty(advertised, fc.boolean(), fc.boolean(),
    fc.integer({ min: 0, max: LOCAL_TOOL_KINDS.length - 1 }),
    async (operations, available, readOnly, index) => {
      const root = mkdtempSync(join(tmpdir(), 'aimo-srt-admission-'));
      let broker: LocalAgentBroker | undefined;
      try {
        const h = setup(root, readOnly);
        const runtime: LocalAgentRuntime = {
          available, sandbox: 'srt-windows', protocolVersion: 2,
          mode: 'tool-executor', piVersion: PI_VERSION,
          ...(operations === undefined ? {} : {
            operations: operations as NonNullable<LocalAgentRuntime['operations']>,
          }),
        };
        const sandbox = new FakeSandbox(runtime);
        broker = new LocalAgentBroker(h.config.directory, 'device', sandbox, h.config);
        broker.setConnected(true);
        const operation = h.operations[index]!;
        const expected = allowedLocalToolKinds(runtime, readOnly).includes(operation.kind);
        const reply = await broker.handle({
          requestId: 'command', projectId: 'project', action: 'start',
          job: { jobId: 'job', requestId: 'request', operation, scope: h.scope },
        });
        assert.equal(sandbox.launches, expected ? 1 : 0);
        assert.equal(broker.journal.all().length, expected ? 1 : 0);
        if (expected) {
          assert.equal(reply.error, undefined);
          assert.equal(reply.job?.phase, 'accepted');
        } else {
          assert.ok(reply.error);
          assert.equal(reply.job, undefined);
          assert.equal(broker.journal.get('job'), undefined);
        }
      } finally {
        try {
          if (broker) { broker.stop(); await broker.drain(); }
        } finally {
          try { broker?.close(); }
          finally { rmSync(root, { recursive: true, force: true }); }
        }
      }
    }), { numRuns: 100 });
});
