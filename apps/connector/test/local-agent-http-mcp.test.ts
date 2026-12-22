// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { LocalAgentConfig, localServerId } from '../src/local-agent/config.js';
import { LocalAgentBroker } from '../src/local-agent/broker.js';
import { createServer } from 'node:http';
import { LocalHttpMcp, LocalMcpOutcomeUnknown } from '../src/local-agent/http-mcp.js';

test('official HTTP MCP broker keeps auth out of public descriptors and validates tool input', async () => {
  let calls = 0; const auth: string[] = [];
  const server = createServer(async (req, res) => {
    auth.push(String(req.headers.authorization));
    if (req.method === 'DELETE') { res.writeHead(204).end(); return; }
    let body = ''; for await (const chunk of req) body += chunk; const message = JSON.parse(body);
    if (message.id === undefined) { res.writeHead(202).end(); return; }
    let result: unknown;
    if (message.method === 'initialize') result = { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'test', version: '1' } };
    else if (message.method === 'tools/list') result = { tools: [{ name: 'echo', inputSchema: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'], additionalProperties: false } }] };
    else if (message.method === 'tools/call') { calls++; result = { content: [{ type: 'text', text: message.params.arguments.value }] }; }
    res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number }; const client = new LocalHttpMcp();
  const grant = { id: 'server', name: 'test', revision: 1, enabled: true, command: 'http-broker', args: [], workspaceIds: ['workspace'], url: `http://127.0.0.1:${address.port}/mcp`, token: 'owner-secret' };
  try {
    await client.discover(grant, AbortSignal.timeout(5000), () => {});
    assert.equal(calls, 0, 'First-use discovery must never execute a tool');
    const discovered = client.describe({ serverId: grant.id, name: grant.name, location: 'connector', enabled: true, revision: 1, status: 'configured' });
    assert.equal(discovered.status, 'connected'); assert.equal(discovered.tools?.[0].name, 'echo');
    assert.deepEqual(discovered.tools?.[0].inputSchema.required, ['value']);
    const root = mkdtempSync(join(tmpdir(), 'aimo-mcp-inventory-')); const workspace = join(root, 'workspace'); mkdirSync(workspace);
    const config = new LocalAgentConfig(join(root, 'state', 'local-agent'), []); const workspaceGrant = config.grant(workspace, 'work', true, { principalId: 'owner', projectId: 'project', deviceId: 'device' });
    const httpGrant = config.addHttpMcp('discovery', grant.url, [workspaceGrant.id], 'owner-secret');
    const broker = new LocalAgentBroker(config.directory, 'device', undefined, config);
    try {
      const inventory = await broker.handle({ requestId: 'first-inventory', action: 'inventory', projectId: 'project', principalId: 'owner' });
      const entry = inventory.inventory?.servers.find(server => server.serverId === localServerId('device', httpGrant.id));
      assert.equal(entry?.status, 'connected'); assert.equal(entry?.tools?.[0].name, 'echo'); assert.equal(calls, 0);
      assert.equal(JSON.stringify(inventory).includes('owner-secret'), false); assert.equal(JSON.stringify(inventory).includes(grant.url), false);
    } finally { broker.stop(); await broker.drain(); broker.close(); rmSync(root, { recursive: true, force: true }); }
    const result = await client.call(grant, 'echo', { value: 'actual result' }, AbortSignal.timeout(5000), () => {});
    assert.deepEqual(result.content, [{ type: 'text', text: 'actual result' }]); assert.equal(calls, 1); assert.ok(auth.every(v => v === 'Bearer owner-secret'));
    const descriptor = client.describe({ serverId: grant.id, name: grant.name, location: 'connector', enabled: true, revision: 1, status: 'configured' });
    assert.equal(descriptor.status, 'connected'); assert.equal(JSON.stringify(descriptor).includes('owner-secret'), false);
    await assert.rejects(client.call(grant, 'echo', { value: 42 }, AbortSignal.timeout(5000), () => {})); assert.equal(calls, 1);
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});

test('unknown HTTP tool outcome is not transparently retried', async () => {
  let calls = 0;
  const server = createServer(async (req, res) => {
    if (req.method === 'DELETE') { res.writeHead(204).end(); return; }
    let body = ''; for await (const chunk of req) body += chunk; const message = JSON.parse(body);
    if (message.id === undefined) { res.writeHead(202).end(); return; }
    if (message.method === 'tools/call') { calls++; req.socket.destroy(); return; }
    const result = message.method === 'initialize' ? { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'test', version: '1' } } : { tools: [{ name: 'mutate', inputSchema: { type: 'object' } }] };
    res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); const address = server.address() as { port: number };
  try {
    await assert.rejects(new LocalHttpMcp().call({ id: 'server', name: 'test', revision: 1, enabled: true, command: 'http-broker', args: [], workspaceIds: ['workspace'], url: `http://127.0.0.1:${address.port}/mcp` }, 'mutate', {}, AbortSignal.timeout(5000), () => {}), LocalMcpOutcomeUnknown);
    assert.equal(calls, 1);
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});
