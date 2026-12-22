// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// One cloud-selected tool per container. No Agent, session, prompt, provider or model bridge.
import { readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { networkInterfaces } from 'node:os';
import { createGrepTool, createFindTool, createLsTool, createReadTool, createWriteTool, createEditTool, createBashTool } from '@earendil-works/pi-coding-agent';
import { McpClient, StdioTransport } from '@earendil-works/pi-mcp';
import Ajv from 'ajv';
process.env.PI_OFFLINE = '1';
const piVersion = JSON.parse(readFileSync(new URL('./node_modules/@earendil-works/pi-coding-agent/package.json', import.meta.url))).version;
if (process.argv.includes('--validate')) {
  let readOnly = false; try { writeFileSync('/opt/aimo-pi/forbidden', 'no'); } catch { readOnly = true; }
  const sandbox = readOnly && Object.values(networkInterfaces()).flat().every(value => value.internal) && /^NoNewPrivs:\s+1$/m.test(readFileSync('/proc/self/status', 'utf8')) && process.getuid() !== 0;
  console.log(JSON.stringify({ piVersion, protocolVersion: 2, mode: 'tool-executor', sandbox })); process.exit(sandbox ? 0 : 1);
}
const limit = 3 * 1024 * 1024;
const send = value => { const text = JSON.stringify(value); if (Buffer.byteLength(text) > limit) throw new Error('tool_result_too_large'); process.stdout.write(text + '\n'); };
const validators = new Ajv({ strict: false, allErrors: false });
const tools = { read: createReadTool('/workspace'), grep: createGrepTool('/workspace'), find: createFindTool('/workspace'), ls: createLsTool('/workspace'), write: createWriteTool('/workspace'), edit: createEditTool('/workspace'), bash: createBashTool('/workspace') };
let config; let started = false; let effectDispatched = false;
const abort = new AbortController();
async function execute(frame) {
  const operation = frame.operation;
  if (!operation || typeof operation.arguments !== 'object' || Array.isArray(operation.arguments)) throw new Error('operation_invalid');
  if (operation.kind === 'mcp_list' || operation.kind === 'mcp_call') {
    const selected = config.servers.filter(s => !operation.serverId || s.id === operation.serverId);
    if (operation.kind === 'mcp_call' && selected.length !== 1) throw new Error('mcp_scope_invalid');
    const servers = [];
    for (const server of selected) {
      const client = new McpClient({ name: 'aimo-tool-executor', version: '2' });
      try {
        await client.connect(new StdioTransport({ command: server.command, args: server.args, cwd: '/workspace', inheritEnv: false, env: { PATH: process.env.PATH, HOME: '/tmp' } }));
        const catalog = await client.listTools({ signal: abort.signal });
        if (operation.kind === 'mcp_list') servers.push({ serverId: server.id, name: server.name, tools: catalog });
        else {
          const tool = catalog.find(t => t.name === operation.arguments.toolName);
          if (!tool || !validators.compile(tool.inputSchema)(operation.arguments.arguments ?? {})) throw new Error('mcp_arguments_invalid');
          // Server-initiated sampling has no handler and cannot reach an LLM.
          effectDispatched = true;
          return await client.callTool(tool.name, operation.arguments.arguments ?? {}, { signal: abort.signal });
        }
      } finally { await client.close(); }
    }
    return { servers };
  }
  const tool = tools[operation.kind];
  if (!tool || (config.readOnly && !['read', 'grep', 'find', 'ls', 'mcp_list'].includes(operation.kind)) || !validators.compile(tool.parameters)(operation.arguments)) throw new Error('tool_arguments_invalid');
  effectDispatched = !['read', 'grep', 'find', 'ls'].includes(operation.kind);
  return await tool.execute(frame.executionId, operation.arguments, abort.signal);
}
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on('line', line => {
  if (Buffer.byteLength(line) > limit) return process.exit(70);
  try {
    const frame = JSON.parse(line);
    if (frame.type === 'init' && !config) { config = frame; send({ type: 'ready', piVersion, protocolVersion: 2, mode: 'tool-executor' }); }
    else if (frame.type === 'execute' && config && !started) {
      started = true;
      void execute(frame).then(result => send({ type: 'result', executionId: frame.executionId, ok: result.isError !== true, result })).catch(() => send({ type: 'result', executionId: frame.executionId, ok: false, unknown: effectDispatched, error: 'tool_execution_failed' }));
    } else if (frame.type === 'cancel') abort.abort();
    else process.exit(70);
  } catch { process.exit(70); }
});
lines.on('close', () => { abort.abort(); process.exit(0); });
