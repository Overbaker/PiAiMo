// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync, chmodSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { LocalAgentConfig, canonicalWorkspace, localServerId } from '../src/local-agent/config.js';
import { LocalAgentBroker } from '../src/local-agent/broker.js';
import { resolvePiPath, mutationPathKey } from '../src/local-agent/mutation-path.js';
import { DockerSandbox, sandboxArguments, PI_VERSION, type SandboxBackend, type WorkerProcess } from '../src/local-agent/sandbox.js';
import { outputDirectory } from '../src/local-agent/outputs.js';
import type { LocalAgentStart, LocalAgentEvent } from '@aimo/contracts/executor';

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'aimo-local-agent-')); const workspace = join(root, 'workspace'); mkdirSync(workspace); chmodSync(root, 0o755); chmodSync(workspace, 0o777);
  const config = new LocalAgentConfig(join(root, 'state', 'local-agent'), []); const grant = config.grant(workspace, 'Test', false, { principalId: 'owner', projectId: 'project', deviceId: 'device' });
  const pin = { image: 'sha256:' + 'a'.repeat(64), piVersion: PI_VERSION, protocolVersion: 2 as const, validatedAt: new Date().toISOString() }; config.setRuntime(pin);
  const start: LocalAgentStart = { jobId: 'test-job', requestId: 'test-request', operation: {kind:'write',arguments:{path:'result.txt',content:'result'}}, scope: { principalId: 'owner', projectId: 'project', conversationId: 'conversation', parentRunId: 'parent-run', deviceId: 'device', workspaceId: grant.id, grantRevision: grant.revision, readOnly: false, workingSetRevision: 1, targets: [], mcpServerIds: [], runtimeVersion: PI_VERSION, durableTaskId: 'task', durableCallId: 'call', deadlineUtc: new Date(Date.now() + 60000).toISOString() } };
  return { root, workspace, config, grant, pin, start, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}
class FakeSandbox implements SandboxBackend {
  pin(configured?: import('../src/local-agent/config.js').RuntimePin) { return configured; }
  frames: Record<string, unknown>[] = []; launches = 0; stopped = 0; emit?: (frame: Record<string, unknown>) => void;
  async probe() { return { available: true, sandbox: 'docker' as const, protocolVersion: 2 as const, mode: 'tool-executor' as const, piVersion: PI_VERSION }; }
  async stopContainer() { this.stopped++; return true; }
  start(_input: unknown, emit: (frame: Record<string, unknown>) => void): WorkerProcess { this.launches++; this.emit = emit; return { send: frame => { this.frames.push(frame); }, stop: async () => { this.stopped++; return true; }, exited: new Promise(() => {}) }; }
}
async function waitFor(check: () => boolean, timeout = 1000) { const end = Date.now() + timeout; while (!check()) { if (Date.now() > end) throw new Error('wait timed out'); await new Promise(r => setTimeout(r, 10)); } }

test('local grants reject ancestors, symlink roots and stale or expanded permissions', () => {
  const h = setup(); try {
    assert.throws(() => h.config.grant(h.root, 'all', false, h.start.scope));
    symlinkSync(h.workspace, join(h.root, 'alias')); assert.throws(() => canonicalWorkspace(join(h.root, 'alias'), []));
    h.config.grant(h.workspace, 'readonly', true, h.start.scope); assert.throws(() => h.config.require(h.grant.id, 1, false, h.start.scope));
    assert.throws(() => h.config.require(h.grant.id, 2, false, h.start.scope));
    assert.equal(h.config.require(h.grant.id, 2, true, h.start.scope).readOnly, true);
    h.config.revoke(h.grant.id); assert.equal(h.config.workspaces('device', 'owner', 'project')[0].availability, 'revoked');
    assert.equal(JSON.stringify(h.config.workspaces('device', 'owner', 'project')).includes(h.workspace), false);
  } finally { h.cleanup(); }
});

test('sandbox arguments isolate complete process and never mount owner credentials', () => {
  const h = setup(); try {
    const args = sandboxArguments(h.pin.image, 'aimo-pi-' + 'b'.repeat(32), h.grant, true);
    assert.equal(args[args.indexOf('--network') + 1], 'none'); assert.ok(args.includes('--read-only')); assert.ok(args.includes('ALL'));
    assert.ok(args.some(x => x.endsWith('dst=/workspace,readonly'))); assert.equal(args.some(x => x.includes('docker.sock')), false);
    assert.throws(() => sandboxArguments('latest', 'test', h.grant, false));
  } finally { h.cleanup(); }
});

test('exactly one explicit tool is dispatched, replay is stable, and cancellation retains uncertainty', async () => {
  const h = setup(); const sandbox = new FakeSandbox(); const broker = new LocalAgentBroker(h.config.directory, 'device', sandbox, h.config); broker.setConnected(true);
  try {
    const command = { requestId: 'req', projectId: 'project', action: 'start' as const, job: h.start };
    assert.equal((await broker.handle(command)).job?.phase, 'accepted');
    sandbox.emit!({ type: 'ready', piVersion: PI_VERSION, protocolVersion: 2, mode: 'tool-executor' });
    assert.equal((await broker.handle(command)).job?.phase, 'running'); assert.equal(sandbox.launches, 1);
    assert.deepEqual(sandbox.frames[0], { type:'execute', executionId:h.start.jobId, operation:h.start.operation });
    assert.equal((await broker.handle({ ...command, job: { ...h.start, operation: {kind:'read',arguments:{path:'other'}} } })).error, 'local_agent_identity_conflict');
    const result = await broker.handle({ requestId: 'cancel', projectId: 'project', action: 'cancel', jobId: h.start.jobId });
    assert.equal(result.job?.outcome, 'unknown'); assert.equal(sandbox.frames.at(-1)?.type,'cancel');
  } finally { broker.stop(); await broker.drain(); broker.close(); h.cleanup(); }
});

test('result is attached to the parent tool identity without any model callback', async () => {
  const h = setup(); const sandbox = new FakeSandbox(); const broker = new LocalAgentBroker(h.config.directory, 'device', sandbox, h.config); broker.setConnected(true); let callbacks=0; assert.equal('onCallback' in broker,false);
  try {
    await broker.handle({requestId:'req',projectId:'project',action:'start',job:h.start});
    sandbox.emit!({type:'ready',piVersion:PI_VERSION,protocolVersion:2,mode:'tool-executor'});
    sandbox.emit!({type:'result',executionId:h.start.jobId,ok:true,result:{content:[{type:'text',text:'done'}]}});
    await waitFor(()=>broker.journal.get(h.start.jobId)?.job.phase==='terminal');
    assert.equal(broker.journal.get(h.start.jobId)?.job.outcome,'succeeded'); assert.equal(callbacks,0);
    assert.deepEqual(broker.journal.get(h.start.jobId)?.job.result,{content:[{type:'text',text:'done'}]});
  } finally {broker.stop();await broker.drain();broker.close();h.cleanup();}
});

test('missing backend never launches an unrestricted worker', async () => {
  const h = setup(); const sandbox = new FakeSandbox(); sandbox.probe = async () => ({ available: false, sandbox: 'docker', protocolVersion: 2, mode: 'tool-executor', piVersion: PI_VERSION });
  const broker = new LocalAgentBroker(h.config.directory, 'device', sandbox, h.config); broker.setConnected(true);
  try { assert.equal((await broker.handle({ requestId: 'req', projectId: 'project', action: 'start', job: h.start })).error, 'sandbox_backend_unavailable'); assert.equal(sandbox.launches, 0); }
  finally { broker.stop(); await broker.drain(); broker.close(); h.cleanup(); }
});

test('an operation the backend did not advertise is refused at admission without a worker', async () => {
  const h = setup(); const sandbox = new FakeSandbox(); sandbox.probe = async () => ({ available: true, sandbox: 'srt-windows', protocolVersion: 2, mode: 'tool-executor', piVersion: PI_VERSION, operations: ['read', 'write', 'edit', 'powershell', 'mcp_list', 'mcp_call'] });
  const broker = new LocalAgentBroker(h.config.directory, 'device', sandbox, h.config); broker.setConnected(true);
  try {
    const reply = await broker.handle({ requestId: 'req', projectId: 'project', action: 'start', job: { ...h.start, operation: { kind: 'bash', arguments: { command: 'ls' } } } });
    assert.equal(reply.error, 'local_operation_unavailable'); assert.equal(sandbox.launches, 0); assert.equal(broker.journal.all().length, 0);
  } finally { broker.stop(); await broker.drain(); broker.close(); h.cleanup(); }
});

const image = process.env.AIMO_LOCAL_PI_TEST_IMAGE;
test('official tools and stdio MCP execute in a real isolated container with zero LLM callbacks', { skip: !image, timeout: 90000 }, async () => {
  const h=setup(); h.config.setRuntime({...h.pin,image:execFileSync('docker',['image','inspect',image!,'--format','{{.Id}}'],{encoding:'utf8'}).trim()});
  writeFileSync(join(h.root,'outside-secret'),'OUTSIDE_SENTINEL');
  writeFileSync(join(h.workspace,'mcp.mjs'), `import {createInterface} from 'node:readline';const send=(id,result)=>console.log(JSON.stringify({jsonrpc:'2.0',id,result}));createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);if(m.method==='initialize')send(m.id,{protocolVersion:m.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'echo',version:'1'}});else if(m.method==='tools/list')send(m.id,{tools:[{name:'echo',inputSchema:{type:'object'}}]});else if(m.method==='tools/call')send(m.id,{content:[{type:'text',text:'MCP isolated'}]});});`);
  const server=h.config.addMcp('echo','node',['/workspace/mcp.mjs'],[h.grant.id]); const serverId=localServerId('device',server.id);
  const broker=new LocalAgentBroker(h.config.directory,'device',new DockerSandbox(),h.config);broker.setConnected(true);let callbacks=0;assert.equal('onCallback' in broker,false);
  const operations:LocalAgentStart['operation'][]=[
    {kind:'write',arguments:{path:'result.txt',content:'one'}},
    {kind:'edit',arguments:{path:'result.txt',edits:[{oldText:'one',newText:'two'}]}},
    {kind:'read',arguments:{path:'result.txt'}},
    {kind:'bash',arguments:{command:`test ! -e '${join(h.root,'outside-secret')}' && test ! -e /var/run/docker.sock && printf isolated`}},
    {kind:'mcp_list',serverId,arguments:{}},
    {kind:'mcp_call',serverId,arguments:{toolName:'echo',arguments:{}}},
  ];
  try {
    for(let i=0;i<operations.length;i++) {
      const start={...h.start,jobId:'tool-'+i,requestId:'request-'+i,operation:operations[i],scope:{...h.start.scope,durableCallId:'call-'+i,mcpServerIds:[serverId],mcpServerRevisions:{[serverId]:server.revision}}};
      assert.equal((await broker.handle({requestId:'command-'+i,projectId:'project',action:'start',job:start})).error,undefined);
      await waitFor(()=>broker.journal.get(start.jobId)?.job.phase==='terminal',12000);
      const job=broker.journal.get(start.jobId)!.job;assert.equal(job.outcome,'succeeded',JSON.stringify(job));assert.ok(job.result);
      if(i===2)assert.ok(JSON.stringify(job.result).includes('two'));
      if(i===5)assert.ok(JSON.stringify(job.result).includes('MCP isolated'));
    }
    assert.equal(callbacks,0);assert.equal(readFileSync(join(h.workspace,'result.txt'),'utf8'),'two');
  } finally {broker.stop();await broker.drain();broker.close();h.cleanup();}
});

test('restart preserves terminal facts and never repeats an accepted process', async () => {
  const h = setup(); const firstBackend = new FakeSandbox(); const first = new LocalAgentBroker(h.config.directory, 'device', firstBackend, h.config); first.setConnected(true);
  await first.handle({ requestId: 'req', projectId: 'project', action: 'start', job: h.start });
  // Persisted accepted identity exists before launch. A second broker models process loss.
  const recoveryBackend = new FakeSandbox(); const second = new LocalAgentBroker(h.config.directory, 'device', recoveryBackend, h.config); second.setConnected(true);
  try { const replay = await second.handle({ requestId: 'req', projectId: 'project', action: 'start', job: h.start }); assert.equal(replay.job?.outcome, 'unknown'); assert.equal(recoveryBackend.launches, 0); assert.equal(recoveryBackend.stopped, 1); }
  finally { first.stop(); await first.drain(); first.close(); second.stop(); await second.drain(); second.close(); h.cleanup(); }
});

test('revocation refuses callbacks and stops an active sandbox', async () => {
  const h = setup(); const sandbox = new FakeSandbox(); const broker = new LocalAgentBroker(h.config.directory, 'device', sandbox, h.config); broker.setConnected(true); let callbacks = 0; assert.equal('onCallback' in broker,false);
  try {
    await broker.handle({ requestId: 'req', projectId: 'project', action: 'start', job: h.start }); h.config.revoke(h.grant.id);
    sandbox.emit!({ type: 'callback', callId: 'call-1', kind: 'model', payload: {} });
    await waitFor(() => broker.journal.get(h.start.jobId)?.job.phase === 'terminal'); assert.equal(callbacks, 0); assert.equal(sandbox.stopped, 1);
  } finally { broker.stop(); await broker.drain(); broker.close(); h.cleanup(); }
});

test('runtime activation affects only new tasks while accepted image remains pinned', async () => {
  const h = setup(); const sandbox = new FakeSandbox(); const broker = new LocalAgentBroker(h.config.directory, 'device', sandbox, h.config); broker.setConnected(true);
  try {
    await broker.handle({ requestId: 'req', projectId: 'project', action: 'start', job: h.start });
    h.config.setRuntime({ ...h.pin, image: 'sha256:' + 'b'.repeat(64) });
    assert.equal(broker.journal.get(h.start.jobId)?.image, h.pin.image); h.config.rollback(); assert.equal(h.config.read().runtime?.image, h.pin.image);
  } finally { broker.stop(); await broker.drain(); broker.close(); h.cleanup(); }
});

test('device channel negotiates worker capability and rejects stale epochs', async () => {
  const { DeviceSession } = await import('../src/channel.js'); const { harness } = await import('./helpers.js');
  const h = setup(); const execution = harness(); const sandbox = new FakeSandbox(); const broker = new LocalAgentBroker(h.config.directory, 'device', sandbox, h.config);
  const messages: Record<string, unknown>[] = [];
  const options = { credentials: { deviceId: 'device', deviceCredential: 'private', channelUrl: 'wss://cloud.test/connector/v1/channel', protocolVersion: 'aimo/v1' as const }, connectorInstanceId: 'instance', cloudUrl: 'https://cloud.test', engine: execution.engine, localAgent: broker };
  const welcome = { schemaVersion: 'aimo/handshake/v1', kind: 'welcome', deviceId: 'device', protocolVersion: 'aimo/v1', connectionEpoch: 'epoch', heartbeatIntervalMs: 1000, maxMessageBytes: 4 * 1024 * 1024, serverTime: new Date().toISOString() };
  const session = new DeviceSession(options, text => messages.push(JSON.parse(text)));
  try {
    assert.equal(session.hello().capabilities.supportsLocalAgent, true); session.welcome({ ...welcome, acceptsLocalAgent: true });
    const envelope = { schemaVersion: 'aimo/v1', commandId: 'inventory-request', connectionEpoch: 'epoch', kind: 'local.agent.command', sentAt: new Date().toISOString(), payload: { requestId: 'inventory', action: 'inventory', projectId: 'project', principalId: 'owner' } };
    await assert.rejects(session.receive(JSON.stringify({ ...envelope, connectionEpoch: 'old' })));
    await session.receive(JSON.stringify(envelope)); assert.equal(messages.at(-1)?.kind, 'local.agent.reply');
    const payload = messages.at(-1)?.payload as { inventory: { workspaces: unknown[] } }; assert.equal(payload.inventory.workspaces.length, 1);
    const legacy = new DeviceSession(options, text => messages.push(JSON.parse(text))); legacy.welcome({ ...welcome, connectionEpoch: 'legacy' });
    await legacy.receive(JSON.stringify({ ...envelope, connectionEpoch: 'legacy' })); assert.equal(messages.at(-1)?.kind, 'error'); legacy.close();
  } finally { session.close(); broker.stop(); await broker.drain(); broker.close(); execution.close(); h.cleanup(); }
});

test('old image readiness and unsolicited model callbacks fail closed', async () => {
  for (const frame of [{type:'ready',piVersion:PI_VERSION,protocolVersion:1}, {type:'callback',kind:'model',callId:'forbidden',payload:{}}]) {
    const h=setup();const sandbox=new FakeSandbox();const broker=new LocalAgentBroker(h.config.directory,'device',sandbox,h.config);broker.setConnected(true);let callbacks=0;assert.equal('onCallback' in broker,false);
    try {await broker.handle({requestId:'req',projectId:'project',action:'start',job:h.start});sandbox.emit!(frame);await waitFor(()=>broker.journal.get(h.start.jobId)?.job.phase==='terminal');assert.notEqual(broker.journal.get(h.start.jobId)?.job.outcome,'succeeded');assert.equal(callbacks,0);assert.equal(sandbox.frames.some(f=>f.type==='execute'),false);}
    finally {broker.stop();await broker.drain();broker.close();h.cleanup();}
  }
});

test('readers and writers share a workspace; one Durable call cannot restart under a new job ID', async () => {
  const h = setup(); const sandbox = new FakeSandbox(); const broker = new LocalAgentBroker(h.config.directory, 'device', sandbox, h.config); broker.setConnected(true);
  const readonly = { ...h.start, operation: { kind: 'read' as const, arguments: { path: 'result.txt' } }, scope: { ...h.start.scope, readOnly: true } };
  try {
    const first = { requestId: 'first', projectId: 'project', action: 'start' as const, job: readonly };
    assert.equal((await broker.handle(first)).error, undefined);
    assert.equal((await broker.handle({ ...first, job: { ...readonly, jobId: 'new-id', requestId: 'new-request' } })).error, 'local_agent_identity_conflict');
    assert.equal((await broker.handle({ ...first, job: { ...readonly, jobId: 'read-2', requestId: 'request-2', scope: { ...readonly.scope, durableCallId: 'call-2' } } })).error, undefined);
    assert.equal(sandbox.launches, 2);
    assert.equal((await broker.handle({ ...first, job: { ...h.start, jobId: 'write-3', requestId: 'request-3', scope: { ...h.start.scope, durableCallId: 'call-3' } } })).error, undefined);
    assert.equal((await broker.handle({ ...first, job: { ...readonly, jobId: 'bad', requestId: 'bad', operation: { kind: 'bash', arguments: { command: 'echo forbidden' } }, scope: { ...readonly.scope, durableCallId: 'bad' } } })).error, 'readonly_operation_refused');
  } finally { broker.stop(); await broker.drain(); broker.close(); h.cleanup(); }
});

test('a configured legacy protocol image is explicitly unavailable', async () => {
  const h = setup();
  try { const state = await new DockerSandbox().probe({ ...h.pin, protocolVersion: 1 } as unknown as typeof h.pin); assert.equal(state.available, false); assert.equal(state.reason, 'runtime_version_unsupported'); }
  finally { h.cleanup(); }
});

test('real executor refuses duplicate execute frames without a second effect', { skip: !image, timeout: 20000 }, async () => {
  const { spawn } = await import('node:child_process');
  const h = setup();
  const child = spawn('docker', ['run', '--rm', '-i', '--network', 'none', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--user', '1000:1000', '--tmpfs', '/tmp:rw,nosuid,nodev,size=67108864,mode=1777', '--mount', `type=bind,src=${h.workspace},dst=/workspace`, image!], { stdio: ['pipe', 'pipe', 'pipe'] });
  child.stderr.resume(); const frames: Record<string, unknown>[] = []; let buffer = '';
  child.stdout.on('data', bytes => { buffer += bytes.toString(); let end; while ((end = buffer.indexOf('\n')) >= 0) { frames.push(JSON.parse(buffer.slice(0, end))); buffer = buffer.slice(end + 1); } });
  const exited = new Promise<number | null>(resolve => child.on('exit', resolve));
  const send = (frame: unknown) => child.stdin.write(JSON.stringify(frame) + '\n');
  try {
    send({ type: 'init', readOnly: false, servers: [] }); await waitFor(() => frames.length > 0, 10000);
    const operation = { type: 'execute', executionId: 'one', operation: { kind: 'bash', arguments: { command: 'printf x >> once.txt' } } };
    send(operation); await waitFor(() => frames.some(frame => frame.type === 'result'), 5000);
    send(operation); assert.equal(await exited, 70);
    assert.equal(readFileSync(join(h.workspace, 'once.txt'), 'utf8'), 'x');
    assert.ok(frames.every(frame => frame.type === 'ready' || frame.type === 'result'));
  } finally { child.stdin.destroy(); child.kill(); h.cleanup(); }
});


test('MCP re-registration between cloud discovery and local admission rejects the frozen revision', async () => {
  const h = setup(); const sandbox = new FakeSandbox(); const broker = new LocalAgentBroker(h.config.directory, 'device', sandbox, h.config); broker.setConnected(true);
  const server = h.config.addMcp('echo', 'node', ['/workspace/old.mjs'], [h.grant.id]); const serverId = localServerId('device', server.id);
  const start: LocalAgentStart = { ...h.start, operation: { kind: 'mcp_call', serverId, arguments: { toolName: 'echo', arguments: {} } }, scope: { ...h.start.scope, mcpServerIds: [serverId], mcpServerRevisions: { [serverId]: server.revision } } };
  try {
    h.config.addMcp('echo', 'node', ['/workspace/new.mjs'], [h.grant.id]);
    assert.equal((await broker.handle({ requestId: 'changed', projectId: 'project', action: 'start', job: start })).error, 'local_mcp_grant_stale');
    const { mcpServerRevisions: _ignored, ...scopeWithoutRevisions } = start.scope;
    assert.equal((await broker.handle({ requestId: 'missing', projectId: 'project', action: 'start', job: { ...start, scope: scopeWithoutRevisions } })).error, 'local_mcp_grant_stale');
    assert.equal(sandbox.launches, 0);
  } finally { broker.stop(); await broker.drain(); broker.close(); h.cleanup(); }
});

test('concurrent admissions cannot duplicate one cloud call during sandbox probe', async () => {
  const h = setup(); const sandbox = new FakeSandbox(); const broker = new LocalAgentBroker(h.config.directory, 'device', sandbox, h.config); broker.setConnected(true);
  const start = { ...h.start, operation: { kind: 'read' as const, arguments: { path: 'result.txt' } }, scope: { ...h.start.scope, readOnly: true } };
  try {
    const results = await Promise.all([start, { ...start, jobId: 'second-job', requestId: 'second-request' }].map(job => broker.handle({ requestId: job.requestId, projectId: 'project', action: 'start', job })));
    assert.equal(results.filter(result => result.job).length, 1); assert.equal(results.filter(result => result.error === 'local_agent_identity_conflict').length, 1); assert.equal(sandbox.launches, 1);
  } finally { broker.stop(); await broker.drain(); broker.close(); h.cleanup(); }
});

test('independent project grants share same-file mutation order without excluding readers', async () => {
  const h = setup(); const sandbox = new FakeSandbox();
  const other = h.config.grant(h.workspace, 'Other project', false, { principalId: 'owner', projectId: 'project-b', deviceId: 'device' });
  const broker = new LocalAgentBroker(h.config.directory, 'device', sandbox, h.config); broker.setConnected(true);
  const start = (jobId: string, projectId: string, workspaceId: string, readOnly: boolean): LocalAgentStart => ({
    ...h.start, jobId, requestId: jobId,
    operation: readOnly ? { kind: 'read', arguments: { path: 'result.txt' } } : h.start.operation,
    scope: { ...h.start.scope, projectId, workspaceId, readOnly, durableCallId: jobId },
  });
  const send = (job: LocalAgentStart) => broker.handle({ requestId: job.jobId, action: 'start', projectId: job.scope.projectId, job });
  const cancel = (job: LocalAgentStart) => broker.handle({ requestId: 'cancel-' + job.jobId, action: 'cancel', projectId: job.scope.projectId, jobId: job.jobId });
  const writerA = start('writer-a', 'project', h.grant.id, false), writerB = start('writer-b', 'project-b', other.id, false);
  const readerA = start('reader-a', 'project', h.grant.id, true), readerB = start('reader-b', 'project-b', other.id, true);
  try {
    assert.notEqual(h.grant.id, other.id, 'Permission identities remain independent');
    assert.equal((await send(writerA)).job?.phase, 'accepted');
    assert.equal((await send(writerB)).job?.phase, 'accepted'); assert.equal(sandbox.launches, 1);
    assert.equal((await send(readerB)).job?.phase, 'accepted'); assert.equal(sandbox.launches, 2);
    await cancel(writerA); assert.equal(sandbox.launches, 3);
    assert.equal((await send(readerA)).job?.phase, 'accepted'); assert.equal(sandbox.launches, 4);
    assert.equal((await send(writerB)).job?.phase, 'accepted'); assert.equal(sandbox.launches, 4);
    await cancel(readerA); await cancel(readerB);
    assert.equal(h.config.require(h.grant.id, h.grant.revision, false, h.start.scope).enabled, true);
    assert.equal(h.config.require(other.id, other.revision, false, writerB.scope).enabled, true);
  } finally { broker.stop(); await broker.drain(); broker.close(); h.cleanup(); }
});

test('ACL revocation is once per physical root and waits for the last enabled grant', async () => {
  const h = setup(); const released: string[] = [];
  const sandbox = Object.assign(new FakeSandbox(), { releaseWorkspace: async (root: string) => { released.push(root); return 'released' as const; } });
  const other = h.config.grant(h.workspace, 'Other', false, { ...h.start.scope, projectId: 'other' });
  const broker = new LocalAgentBroker(h.config.directory, 'device', sandbox, h.config);
  try {
    h.config.revoke(h.grant.id); await broker.revokeWorkspace(h.grant.id); assert.deepEqual(released, []);
    h.config.revoke(other.id);
    await Promise.all([broker.revokeWorkspace(other.id), broker.revokeWorkspace(h.grant.id)]);
    await broker.revokeWorkspace(other.id);
    assert.deepEqual(released, [h.workspace]);
  } finally { broker.stop(); await broker.drain(); broker.close(); h.cleanup(); }
});

for (const outcome of ['pending', 'failed'] as const) test(`ACL ${outcome} cleanup stays recorded and is retried on restart`, async () => {
  const h = setup(); const released: string[] = [];
  const sandbox = Object.assign(new FakeSandbox(), { releaseWorkspace: async (root: string) => { released.push(root); return outcome; } });
  const broker = new LocalAgentBroker(h.config.directory, 'device', sandbox, h.config); broker.setConnected(true);
  let second: LocalAgentBroker | undefined;
  try {
    h.config.revoke(h.grant.id);
    // Covers config.revoke without the folder-authorization callback.
    await broker.handle({ requestId: 'inventory', action: 'inventory', projectId: 'project' });
    assert.deepEqual(released, [h.workspace]);
    assert.deepEqual(JSON.parse(readFileSync(join(h.config.directory, 'acl-cleanup.json'), 'utf8')).roots, [h.workspace]);
    broker.stop(); await broker.drain(); broker.close();
    const recovered: string[] = [];
    const next = Object.assign(new FakeSandbox(), { releaseWorkspace: async (root: string) => { recovered.push(root); return 'released' as const; } });
    second = new LocalAgentBroker(h.config.directory, 'device', next, h.config); second.setConnected(true);
    await second.handle({ requestId: 'inventory-2', action: 'inventory', projectId: 'project' });
    assert.deepEqual(recovered, [h.workspace]);
    assert.deepEqual(JSON.parse(readFileSync(join(h.config.directory, 'acl-cleanup.json'), 'utf8')).roots, []);
  } finally {
    broker.stop(); await broker.drain(); broker.close();
    if (second) { second.stop(); await second.drain(); second.close(); }
    h.cleanup();
  }
});

test('granting a root again drops its stale cleanup obligation instead of blocking the folder', async () => {
  const h = setup();
  const sandbox = Object.assign(new FakeSandbox(), { releaseWorkspace: async () => 'failed' as const });
  const broker = new LocalAgentBroker(h.config.directory, 'device', sandbox, h.config); broker.setConnected(true);
  try {
    h.config.revoke(h.grant.id);
    await broker.handle({ requestId: 'inventory', action: 'inventory', projectId: 'project' });
    assert.deepEqual(JSON.parse(readFileSync(join(h.config.directory, 'acl-cleanup.json'), 'utf8')).roots, [h.workspace]);
    const grant = h.config.grant(h.workspace, 'Again', false, h.start.scope);
    const job = { ...h.start, scope: { ...h.start.scope, grantRevision: grant.revision } };
    assert.equal((await broker.handle({ requestId: 'start', action: 'start', projectId: 'project', job })).error, undefined);
    assert.equal(sandbox.launches, 1);
    assert.deepEqual(JSON.parse(readFileSync(join(h.config.directory, 'acl-cleanup.json'), 'utf8')).roots, []);
  } finally { broker.stop(); await broker.drain(); broker.close(); h.cleanup(); }
});

test('CLI status and rollback probe the selected backend pin', async () => {
  const { localAgentCli } = await import('../src/local-agent/cli.js');
  const h = setup(); const output: unknown[] = []; const seen: unknown[] = [];
  const nativePin = { ...h.pin, image: 'sha256:' + 'c'.repeat(64) };
  const sandbox = new FakeSandbox();
  sandbox.pin = configured => { seen.push(configured); return nativePin; };
  const backend: SandboxBackend = { ...sandbox, pin: sandbox.pin, start: sandbox.start.bind(sandbox), stopContainer: sandbox.stopContainer.bind(sandbox),
    probe: async pin => { assert.equal(pin, nativePin); return { available: false, sandbox: 'srt-windows', protocolVersion: 2, mode: 'tool-executor', operations: ['read'], reason: 'sandbox_not_installed' }; } };
  try {
    h.config.setRuntime({ ...h.pin, image: 'sha256:' + 'b'.repeat(64) });
    for (const verb of ['status', 'runtime-rollback']) await localAgentCli([verb, '--data-dir', join(h.root, 'state')], { sandbox: () => backend, output: value => output.push(value) });
    assert.deepEqual(seen, [{ ...h.pin, image: 'sha256:' + 'b'.repeat(64) }, h.pin]);
    const status = output[0] as { backend: string; operations: string[]; reason: string };
    assert.equal(status.backend, 'srt-windows'); assert.deepEqual(status.operations, ['read']); assert.equal(status.reason, 'sandbox_not_installed');
    const previousExitCode = process.exitCode;
    try {
      for (const verb of ['sandbox-install', 'sandbox-uninstall', 'sandbox-status']) {
        await localAgentCli([verb, '--data-dir', join(h.root, 'state')], { platform: 'linux', sandbox: () => backend, output: value => output.push(value) });
        assert.deepEqual(output.at(-1), { error: 'windows_sandbox_platform_required' }); assert.equal(process.exitCode, 1);
      }
    } finally { process.exitCode = previousExitCode; }
  } finally { h.cleanup(); }
});

test('a terminal result outside the job contract is journaled and replied as a bounded summary with its outcome kept', async () => {
  const h = setup(); const sandbox = new FakeSandbox(); const broker = new LocalAgentBroker(h.config.directory, 'device', sandbox, h.config); broker.setConnected(true);
  try {
    await broker.handle({requestId:'req',projectId:'project',action:'start',job:h.start});
    sandbox.emit!({type:'ready',piVersion:PI_VERSION,protocolVersion:2,mode:'tool-executor'});
    // An unpaired surrogate and an over-long string are both refused by the LocalAgentJob contract.
    sandbox.emit!({type:'result',executionId:h.start.jobId,ok:true,result:{content:[{type:'text',text:'head \uD800 tail'},{type:'text',text:'x'.repeat(70_000)}]}});
    await waitFor(()=>broker.journal.get(h.start.jobId)?.job.phase==='terminal');
    const reply = await broker.handle({requestId:'status',projectId:'project',action:'status',jobId:h.start.jobId});
    assert.equal(reply.job?.outcome,'succeeded'); assert.equal(reply.job?.result,undefined);
    assert.match(reply.job?.error ?? '',/^local_result_withheld:invalid_contract/);
    assert.ok(reply.job?.summary?.startsWith('head  tail')); assert.ok((reply.job?.summary?.length ?? 0) <= 16_384);
    assert.deepEqual(broker.journal.get(h.start.jobId)?.job, reply.job, 'the journal keeps the sendable form');
    const kept = JSON.parse(readFileSync(join(h.config.directory, 'withheld', h.start.jobId + '.json'), 'utf8'));
    assert.equal(kept.result.content[1].text.length, 70_000, 'the full observation stays on the device');
  } finally {broker.stop();await broker.drain();broker.close();h.cleanup();}
});

test('a shell result whose structured output exceeds the contract keeps its model-visible text and the output tail', async () => {
  const h = setup(); const sandbox = new FakeSandbox(); const broker = new LocalAgentBroker(h.config.directory, 'device', sandbox, h.config); broker.setConnected(true);
  try {
    await broker.handle({requestId:'req',projectId:'project',action:'start',job:h.start});
    sandbox.emit!({type:'ready',piVersion:PI_VERSION,protocolVersion:2,mode:'tool-executor'});
    // Pi 1.4 bash/powershell: text bounded to 50 KB, structuredContent.output up to 1 MiB (2026-10-27 job ea8763cd).
    const output = 'a'.repeat(200_000) + 'END';
    sandbox.emit!({type:'result',executionId:h.start.jobId,ok:true,result:{content:[{type:'text',text:'visible tail END'}],structuredContent:{output,truncated:false,exit_code:0,wall_time_seconds:1}}});
    await waitFor(()=>broker.journal.get(h.start.jobId)?.job.phase==='terminal');
    const reply = await broker.handle({requestId:'status',projectId:'project',action:'status',jobId:h.start.jobId});
    assert.equal(reply.job?.outcome,'succeeded'); assert.equal(reply.job?.error,undefined);
    assert.deepEqual(reply.job?.result?.content,[{type:'text',text:'visible tail END'}]);
    const structured = reply.job?.result?.structuredContent as { output: string; truncated: boolean; exit_code: number };
    assert.equal(structured.truncated,true); assert.equal(structured.exit_code,0); assert.ok(structured.output.endsWith('END')); assert.ok(structured.output.length <= 65_536);
  } finally {broker.stop();await broker.drain();broker.close();h.cleanup();}
});

test('the withheld form is contract-valid even when the previous error itself is malformed', async () => {
  const { sendableJob } = await import('../src/local-agent/sendable.js');
  const { assertContract } = await import('@aimo/contracts/executor');
  const job = { jobId:'j', parentRunId:'r', deviceId:'d', workspaceId:'w', revision:3, phase:'terminal' as const, outcome:'failed' as const, eventSequence:3, scopeDigest:'s', runtimeVersion:'1.5.0', outputs:[],
    error:'boom \uDC00 '.repeat(400), result:{ content:[{ type:'text', text:'y'.repeat(70_000) }] } };
  const sent = sendableJob(job);
  assert.doesNotThrow(() => assertContract('LocalAgentJob', sent));
  assert.equal(sent.outcome, 'failed'); assert.equal(sent.result, undefined); assert.match(sent.error!, /^local_result_withheld:/);
});

function queuedJob(base: LocalAgentStart, id: string, path = id): LocalAgentStart {
  return { ...base, jobId: id, requestId: id, operation: { kind: 'edit', arguments: { path, oldText: 'old', newText: 'new' } }, scope: { ...base.scope, durableCallId: id } };
}
const readyFrame = { type: 'ready', piVersion: PI_VERSION, protocolVersion: 2, mode: 'tool-executor' };

test('mutation paths follow Pi normalization in the backend namespace', () => {
  assert.equal(resolvePiPath('@foo\u202Fbar.txt', '/workspace', false), '/workspace/foo bar.txt');
  assert.equal(resolvePiPath('file:///workspace/foo%20bar.txt', '/workspace', false), '/workspace/foo bar.txt');
  for (const path of ['/c/project/foo.txt', '/mnt/c/project/foo.txt', '/cygdrive/c/project/foo.txt', 'file:///C:/project/foo.txt']) {
    assert.equal(resolvePiPath(path, 'C:\\project', true), 'C:\\project\\foo.txt');
  }
  assert.equal(resolvePiPath('~/foo', '/workspace', false, '/tmp'), '/tmp/foo');
  assert.equal(mutationPathKey('/workspace-other/foo', '/data/project', true), undefined);
});

for (const alias of ['/workspace/result.txt', '@result.txt', 'file:///workspace/result.txt', '@file:///workspace/result.txt']) {
  test(`Docker relative and ${alias} mutations serialize while different files run`, async () => {
    const h = setup(); const sandbox = new FakeSandbox();
    const broker = new LocalAgentBroker(h.config.directory, 'device', sandbox, h.config); broker.setConnected(true);
    const send = (job: LocalAgentStart) => broker.handle({ requestId: job.jobId, action: 'start', projectId: 'project', job });
    try {
      await send(h.start); const first = sandbox.emit!;
      assert.equal((await send(queuedJob(h.start, 'alias', alias))).job?.phase, 'accepted');
      assert.equal(sandbox.launches, 1);
      await send(queuedJob(h.start, 'different', 'different.txt')); assert.equal(sandbox.launches, 2);
      first(readyFrame); first({ type: 'result', executionId: h.start.jobId, ok: true, result: {} });
      await waitFor(() => sandbox.launches === 3); sandbox.emit!(readyFrame);
      assert.equal(sandbox.frames.at(-1)?.executionId, 'alias');
    } finally { broker.stop(); await broker.drain(); broker.close(); h.cleanup(); }
  });
}

test('exit before a delayed stop(false) releases both the slot and same-file queue', async () => {
  const h = setup(); h.config.setMaxConcurrentJobs(1);
  const sandbox = new FakeSandbox(); let exit!: (code: number) => void; let settleStop!: (stopped: boolean) => void;
  const originalStart = sandbox.start.bind(sandbox);
  sandbox.start = (input, emit) => {
    const worker = originalStart(input, emit);
    return sandbox.launches === 1 ? { ...worker,
      stop: () => new Promise<boolean>(resolve => { settleStop = resolve; }),
      exited: new Promise<number>(resolve => { exit = resolve; }),
    } : worker;
  };
  const broker = new LocalAgentBroker(h.config.directory, 'device', sandbox, h.config); broker.setConnected(true);
  const send = (job: LocalAgentStart) => broker.handle({ requestId: job.jobId, action: 'start', projectId: 'project', job });
  try {
    await send(h.start); await send(queuedJob(h.start, 'next', 'result.txt'));
    sandbox.emit!(readyFrame); sandbox.emit!({ type: 'result', executionId: h.start.jobId, ok: true, result: {} });
    exit(0); await new Promise<void>(resolve => setImmediate(resolve));
    assert.notEqual(broker.journal.get(h.start.jobId)?.job.phase, 'terminal');
    assert.equal(sandbox.launches, 1);
    settleStop(false); await waitFor(() => sandbox.launches === 2);
    assert.equal(broker.journal.get(h.start.jobId)?.job.outcome, 'unknown');
    sandbox.emit!(readyFrame); assert.equal(sandbox.frames.at(-1)?.executionId, 'next');
  } finally { settleStop?.(false); broker.stop(); await broker.drain(); broker.close(); h.cleanup(); }
});

test('different-file writes launch concurrently; canonical same-file edits launch in admission order', async () => {
  const h = setup(); const sandbox = new FakeSandbox(); const broker = new LocalAgentBroker(h.config.directory, 'device', sandbox, h.config); broker.setConnected(true);
  const send = (job: LocalAgentStart) => broker.handle({ requestId: job.jobId, action: 'start', projectId: 'project', job });
  try {
    await send(h.start); const first = sandbox.emit!;
    const different = queuedJob(h.start, 'different'); different.operation = { kind: 'write', arguments: { path: 'different.txt', content: 'x' } };
    await send(different); assert.equal(sandbox.launches, 2);
    await send(queuedJob(h.start, 'edit-1', './result.txt'));
    await send(queuedJob(h.start, 'edit-2', '/workspace/result.txt'));
    assert.equal(sandbox.launches, 2);
    first(readyFrame); first({ type: 'result', executionId: h.start.jobId, ok: true, result: {} });
    await waitFor(() => sandbox.launches === 3);
    const second = sandbox.emit!; second(readyFrame);
    assert.equal(sandbox.frames.at(-1)?.executionId, 'edit-1');
    second({ type: 'result', executionId: 'edit-1', ok: true, result: {} });
    await waitFor(() => sandbox.launches === 4); sandbox.emit!(readyFrame);
    assert.equal(sandbox.frames.at(-1)?.executionId, 'edit-2');
  } finally { broker.stop(); await broker.drain(); broker.close(); h.cleanup(); }
});

test('cap queues promptly; queued cancel and deadline never launch; terminal timing contains no arguments', async () => {
  const h = setup(); h.config.setMaxConcurrentJobs(1);
  const sandbox = new FakeSandbox(); const broker = new LocalAgentBroker(h.config.directory, 'device', sandbox, h.config); broker.setConnected(true);
  const traces: string[] = []; broker.onTrace = line => traces.push(line);
  const send = (job: LocalAgentStart) => broker.handle({ requestId: job.jobId, action: 'start', projectId: 'project', job });
  try {
    await send(h.start);
    const cancelled = queuedJob(h.start, 'cancelled');
    assert.equal((await send(cancelled)).job?.phase, 'accepted'); assert.equal(sandbox.launches, 1);
    assert.equal((await broker.handle({ requestId: 'cancel', projectId: 'project', action: 'cancel', jobId: cancelled.jobId })).job?.outcome, 'cancelled');
    const expired = queuedJob(h.start, 'expired'); expired.scope.deadlineUtc = new Date(Date.now() + 150).toISOString();
    await send(expired);
    await waitFor(() => broker.journal.get('expired')?.job.phase === 'terminal');
    assert.equal(broker.journal.get('expired')?.job.error, 'local_agent_expired');
    assert.equal(sandbox.launches, 1);
    await send(queuedJob(h.start, 'next'));
    sandbox.emit!(readyFrame); sandbox.emit!({ type: 'result', executionId: h.start.jobId, ok: true, result: { secret: 'never-log-this' } });
    await waitFor(() => sandbox.launches === 2);
    assert.equal(traces.length, 3);
    assert.match(traces.find(line => line.includes('jobId=test-job'))!, /queuedMs=\d+ launchMs=\d+ execMs=\d+ totalMs=\d+ outcome=succeeded/);
    assert.match(traces.find(line => line.includes('jobId=cancelled'))!, /queuedMs=na launchMs=na execMs=na/);
    assert.ok(traces.every(line => !line.includes('never-log-this') && !line.includes('result.txt') && !line.includes('oldText')));
  } finally { broker.stop(); await broker.drain(); broker.close(); h.cleanup(); }
});

test('queued work honours grant revocation and restart never replays it', async () => {
  const h = setup(); h.config.setMaxConcurrentJobs(1);
  const sandbox = new FakeSandbox(); const broker = new LocalAgentBroker(h.config.directory, 'device', sandbox, h.config); broker.setConnected(true);
  let recovered: LocalAgentBroker | undefined;
  const send = (job: LocalAgentStart) => broker.handle({ requestId: job.jobId, action: 'start', projectId: 'project', job });
  try {
    await send(h.start); await send(queuedJob(h.start, 'queued'));
    const backend = new FakeSandbox(); recovered = new LocalAgentBroker(h.config.directory, 'device', backend, h.config);
    await recovered.handle({ requestId: 'status', projectId: 'project', action: 'status', jobId: 'queued' });
    assert.equal(recovered.journal.get('queued')?.job.outcome, 'unknown'); assert.equal(backend.launches, 0);
    h.config.revoke(h.grant.id); await broker.revokeWorkspace(h.grant.id);
    assert.equal(sandbox.launches, 1); assert.equal(broker.journal.get('queued')?.job.outcome, 'cancelled');
  } finally { broker.stop(); await broker.drain(); broker.close(); if (recovered) { recovered.stop(); await recovered.drain(); recovered.close(); } h.cleanup(); }
});

test('existing file aliases share a mutation queue while shell jobs run concurrently', async () => {
  const h = setup(); const sandbox = new FakeSandbox(); const broker = new LocalAgentBroker(h.config.directory, 'device', sandbox, h.config); broker.setConnected(true);
  sandbox.probe = async () => ({ available: true, sandbox: 'docker', protocolVersion: 2, mode: 'tool-executor', piVersion: PI_VERSION, operations: ['read', 'write', 'edit', 'bash', 'powershell'] });
  const send = (job: LocalAgentStart) => broker.handle({ requestId: job.jobId, action: 'start', projectId: 'project', job });
  try {
    writeFileSync(join(h.workspace, 'result.txt'), 'old'); symlinkSync(join(h.workspace, 'result.txt'), join(h.workspace, 'alias.txt'));
    await send(h.start); await send(queuedJob(h.start, 'alias', 'alias.txt')); assert.equal(sandbox.launches, 1);
    for (const kind of ['bash', 'powershell'] as const) {
      const job = queuedJob(h.start, kind); job.operation = { kind, arguments: { command: 'echo sample' } };
      await send(job);
    }
    assert.equal(sandbox.launches, 3);
    await broker.handle({ requestId: 'cancel', projectId: 'project', action: 'cancel', jobId: h.start.jobId });
    assert.equal(sandbox.launches, 4);
    assert.equal(h.config.maxConcurrentJobs, 16);
    assert.throws(() => h.config.setMaxConcurrentJobs(0));
  } finally { broker.stop(); await broker.drain(); broker.close(); h.cleanup(); }
});

test('an unconfirmed worker stop retains its slot and file queue until observed exit', async () => {
  const h = setup(); h.config.setMaxConcurrentJobs(1);
  const sandbox = new FakeSandbox(); let exit!: (code: number) => void;
  const originalStart = sandbox.start.bind(sandbox);
  sandbox.start = (input, emit) => {
    const worker = originalStart(input, emit);
    return sandbox.launches === 1 ? { ...worker, stop: async () => false, exited: new Promise<number>(resolve => { exit = resolve; }) } : worker;
  };
  const broker = new LocalAgentBroker(h.config.directory, 'device', sandbox, h.config); broker.setConnected(true);
  const send = (job: LocalAgentStart) => broker.handle({ requestId: job.jobId, action: 'start', projectId: 'project', job });
  try {
    await send(h.start); await send(queuedJob(h.start, 'next', 'result.txt'));
    const reply = await broker.handle({ requestId: 'cancel', projectId: 'project', action: 'cancel', jobId: h.start.jobId });
    assert.equal(reply.job?.outcome, 'unknown'); assert.equal(sandbox.launches, 1);
    exit(0); await waitFor(() => sandbox.launches === 2);
  } finally { broker.stop(); await broker.drain(); broker.close(); h.cleanup(); }
});
