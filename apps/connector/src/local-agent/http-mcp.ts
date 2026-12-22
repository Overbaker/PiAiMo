// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { McpClient, StreamableHttpTransport, McpAuthRequiredError } from '@earendil-works/pi-mcp';
import { Ajv } from 'ajv';
import type { JsonObject, ScopedMcpServer, ScopedMcpTool } from '@aimo/contracts/executor';
import type { McpGrant } from './config.js';
const ajv = new Ajv({ allErrors: true, strict: false, validateFormats: false });
export class LocalMcpOutcomeUnknown extends Error {}
export class LocalHttpMcp {
  private observations = new Map<string, { revision: number; status: ScopedMcpServer['status']; tools?: ScopedMcpTool[] }>();
  describe(server: ScopedMcpServer): ScopedMcpServer { const value = this.observations.get(server.serverId.split(':').at(-1)!); return value?.revision === server.revision ? { ...server, status: value.status, ...(value.tools ? { tools: value.tools } : {}) } : server; }
  async discover(server: McpGrant, signal: AbortSignal, checkAuthority: () => void): Promise<void> {
    try { await this.run(server, undefined, {}, signal, checkAuthority); } catch { /* Observation records truthful unavailable/auth state. */ }
  }
  call(server: McpGrant, toolName: string, args: JsonObject, signal: AbortSignal, checkAuthority: () => void): Promise<JsonObject> { return this.run(server, toolName, args, signal, checkAuthority); }
  private async run(server: McpGrant, toolName: string | undefined, args: JsonObject, signal: AbortSignal, checkAuthority: () => void): Promise<JsonObject> {
    if (!server.url) throw new Error('mcp_wrong_transport');
    const client = new McpClient({ name: 'AiMo Connector broker', version: '1', requestTimeoutMs: 15000 }); let dispatched = false;
    const observe = (status: ScopedMcpServer['status'], tools?: ScopedMcpTool[]) => this.observations.set(server.id, { revision: server.revision, status, ...(tools ? { tools } : {}) });
    try {
      const endpoint = new URL(server.url);
      await client.connect(new StreamableHttpTransport({ url: endpoint, openGetStream: false, maxMessageBytes: 2 * 1024 * 1024,
        ...(server.token ? { headers: { Authorization: `Bearer ${server.token}` } } : {}),
        // No redirects, alternate destination or inherited account configuration.
        fetch: async (input, init) => { if (new URL(input).href !== endpoint.href) throw new Error('mcp_endpoint_mismatch'); signal.throwIfAborted(); checkAuthority(); return fetch(input, { ...init, redirect: 'error', signal: AbortSignal.any([signal, ...(init?.signal ? [init.signal] : []), AbortSignal.timeout(15000)]) }); },
      }));
      const tools = await client.listTools({ signal });
      if (tools.length > 256) throw new Error('mcp_catalog_too_large');
      const publicTools = tools.map(t => ({ name: t.name, ...(t.description ? { description: t.description } : {}), inputSchema: t.inputSchema as JsonObject })); if (Buffer.byteLength(JSON.stringify(publicTools)) > 128 * 1024) throw new Error('mcp_catalog_too_large');
      observe('connected', publicTools);
      if (toolName === undefined) return { tools: publicTools as unknown as JsonObject[] };
      const tool = tools.find(t => t.name === toolName); if (!tool) throw new Error('mcp_tool_missing');
      if (!ajv.compile(tool.inputSchema)(args)) throw new Error('mcp_arguments_invalid');
      checkAuthority(); signal.throwIfAborted(); dispatched = true;
      return await client.callTool(toolName, args, { signal, timeoutMs: 15000 }) as unknown as JsonObject;
    } catch (error) {
      observe(error instanceof McpAuthRequiredError ? 'needs_auth' : 'unavailable');
      if (dispatched) throw new LocalMcpOutcomeUnknown('local_mcp_outcome_unknown');
      throw new Error(error instanceof McpAuthRequiredError ? 'mcp_needs_auth' : 'mcp_unavailable');
    } finally { await client.close().catch(() => undefined); }
  }
}
