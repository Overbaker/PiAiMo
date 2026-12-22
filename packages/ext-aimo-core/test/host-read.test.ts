// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { mkdir, writeFile, realpath, symlink, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { it } from 'node:test';
import fc from 'fast-check';
import { Type, type ArtifactReadResult, type HostResult } from '@aimo/host-api';
import { defineExtension, defineTool } from '@earendil-works/pi-durable';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import { ctx, fakeHost, identity, openCore, withDirectory } from './helpers.js';

it('P03: authorization is checked on every artifact read; images and text preserve L0 content', () => withDirectory(async directory => {
  const host = fakeHost();
  let authorized = true;
  const requests: { path: string; callId: string; offset?: number; limit?: number }[] = [];
  host.artifacts.read = async (context, input) => {
    assert.deepEqual({ ...context, signal: undefined }, { ...identity, durableConversationId: String(runtime.root.id), signal: undefined });
    assert.equal(input.reader, 'parent');
    requests.push(input);
    if (!authorized) return { ok: false, error: { code: 'unauthorized', message: 'Revoked' } } as HostResult<ArtifactReadResult>;
    const extension = input.path.split('.').at(-1)!;
    const mimeType = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }[extension];
    return { ok: true, value: { artifactRef: { artifactId: 'artifact', version: 1 }, content: mimeType
      ? [{ type: 'image', mimeType, data: 'aW1hZ2U=' }]
      : [{ type: 'text', text: 'authorized artifact text' }] } };
  };
  const runtime = await openCore(host, () => new NodeExecutionEnv({ cwd: directory }));
  try {
    await fc.assert(fc.asyncProperty(fc.boolean(), fc.constantFrom('txt', 'png', 'jpg', 'jpeg', 'gif', 'webp'), async (grant, extension) => {
      authorized = grant;
      const result = await runtime.call('read', { path: `/aimo/artifacts/artifact/1/file.${extension}`, offset: 3, limit: 7 });
      assert.equal(result.isError, !grant);
      if (grant) assert.equal(result.content[0]!.type, extension === 'txt' ? 'text' : 'image');
      else assert.ok(!result.content.some(block => block.type === 'image' || (block.type === 'text' && block.text.includes('authorized artifact text'))));
      assert.equal(requests.at(-1)!.offset, 3);
      assert.equal(requests.at(-1)!.limit, 7);
      if (grant) assert.deepEqual(result.details, { artifactRef: { artifactId: 'artifact', version: 1 } });
    }), { seed: 503, numRuns: 24 });
    assert.equal(new Set(requests.map(request => request.callId)).size, requests.length);
    authorized = true;
    assert.equal((await runtime.call('read', { path: '/aimo/artifacts/artifact/1/file.png' })).isError, false);
    authorized = false;
    assert.equal((await runtime.call('read', { path: '/aimo/artifacts/artifact/1/file.png' })).isError, true);
  } finally { await runtime.close(); }
}));

it('P03: a D8 inner-call identity remains a codemode read rather than parent visual evidence', async () => {
  const host = fakeHost();
  const readers: string[] = [];
  host.artifacts.read = async (_context, input) => {
    readers.push(input.reader);
    return { ok: true, value: { artifactRef: { artifactId: 'artifact', version: 1 }, content: [{ type: 'image', mimeType: 'image/png', data: 'aW1hZ2U=' }] } };
  };
  const runtime = await openCore(host);
  const probe = defineExtension({
    name: 'inner-read-probe', tools: [defineTool({
      name: 'inner_read', description: 'Exercise the D8 inner API.', parameters: Type.Object({ path: Type.String() }),
      async execute(args, api, context) {
        const read = (await api.agent(context)).tools.find(tool => tool.name === 'read')!;
        return read.execute(args, { ...api, callId: `${api.callId}#1` }, context);
      },
    })],
  });
  try {
    runtime.registry.install(probe);
    await runtime.root.configure({ extensions: { add: [probe] } }, ctx);
    await runtime.call('read', { path: '/aimo/artifacts/artifact/1/image.png' });
    await runtime.call('inner_read', { path: '/aimo/artifacts/artifact/1/image.png' });
    assert.deepEqual(readers, ['parent', 'codemode']);
  } finally { await runtime.close(); }
});

it('P03: traversal and artifact symlinks stay at L0; aliases cannot bypass revocation; ordinary reads stay native', () => withDirectory(async directory => {
  const artifactRoot = join(directory, 'aimo', 'artifacts');
  const project = join(directory, 'project');
  await mkdir(join(artifactRoot, 'artifact', '1'), { recursive: true });
  await mkdir(project);
  await writeFile(join(artifactRoot, 'artifact', '1', 'secret.txt'), 'protected artifact');
  await writeFile(join(project, 'ordinary.txt'), 'one\ntwo\nthree\n');
  await symlink(join(artifactRoot, 'artifact', '1', 'secret.txt'), join(project, 'artifact-link'));
  await symlink(join(project, 'ordinary.txt'), join(artifactRoot, 'artifact', '1', 'symlink.txt'));
  class SandboxEnv extends NodeExecutionEnv {
    override async canonicalPath(path: string, context: typeof ctx) {
      const result = await super.canonicalPath(path, context);
      return result.ok && result.value.startsWith(artifactRoot + '/')
        ? { ok: true as const, value: '/aimo/artifacts/' + relative(artifactRoot, result.value) } : result;
    }
  }
  const host = fakeHost();
  let authorized = true;
  const requests: string[] = [];
  host.artifacts.read = async (_context, input) => {
    requests.push(input.path);
    const denied = { ok: false, error: { code: 'unauthorized', message: 'Artifact path or authorization refused' } } as HostResult<ArtifactReadResult>;
    if (!authorized || !/^\/aimo\/artifacts\/artifact\/1\/[^/\\]+$/.test(input.path) || input.path.includes('..')) return denied;
    const path = join(artifactRoot, input.path.slice('/aimo/artifacts/'.length));
    if (await realpath(path) !== path) return denied;
    return { ok: true, value: { artifactRef: { artifactId: 'artifact', version: 1 }, content: [{ type: 'text', text: await readFile(path, 'utf8') }] } };
  };
  const runtime = await openCore(host, () => new SandboxEnv({ cwd: project }));
  try {
    for (const path of [
      '/aimo/artifacts/artifact/1/../../project/ordinary.txt', '/aimo/artifacts/../host/snapshot/file',
      '/aimo/host/../artifacts/artifact/1/secret.txt', '/aimo/artifacts/artifact/1/symlink.txt',
      '/aimo/artifacts/artifact/1/secret.txt/extra',
    ]) {
      const before = requests.length;
      assert.equal((await runtime.call('read', { path })).isError, true, path);
      assert.equal(requests.length, before + 1);
    }
    const granted = await runtime.call('read', { path: 'artifact-link' });
    assert.equal(granted.isError, false);
    assert.deepEqual(granted.content, [{ type: 'text', text: 'protected artifact' }]);
    authorized = false;
    assert.equal((await runtime.call('read', { path: 'artifact-link' })).isError, true);
    const before = requests.length;
    const ordinary = await runtime.call('read', { path: 'ordinary.txt', offset: 2, limit: 1 });
    assert.deepEqual(ordinary.content[0], { type: 'text', text: 'two' });
    assert.ok(ordinary.content.some(block => block.type === 'text' && block.text.includes('Use offset=3')));
    assert.equal(requests.length, before);
  } finally { await runtime.close(); }
}));

it('codemode authorizes artifact reads on every call and observes revocation', () => withDirectory(async directory => {
  class ScratchEnvironment extends NodeExecutionEnv {
    private scratchPath(path: string) { return path === '/scratch' || path.startsWith('/scratch/') ? join(directory, path.slice(1)) : path; }
    override async createDir(...args: Parameters<NodeExecutionEnv['createDir']>) {
      args[0] = this.scratchPath(args[0]); return super.createDir(...args);
    }
    override async writeFile(...args: Parameters<NodeExecutionEnv['writeFile']>) {
      args[0] = this.scratchPath(args[0]); return super.writeFile(...args);
    }
  }
  const host = fakeHost();
  let authorized = true;
  const requests: string[] = [];
  host.environment = async () => ({ ok: true, value: new ScratchEnvironment({ cwd: directory }) });
  host.artifacts.read = async (_context, input) => {
    assert.equal(input.reader, 'codemode');
    requests.push(input.callId);
    return authorized
      ? { ok: true, value: { artifactRef: { artifactId: 'artifact', version: 1 }, content: [{ type: 'text', text: 'authorized artifact' }] } }
      : { ok: false, error: { code: 'artifact_unauthorized', message: 'Revoked' } };
  };
  const runtime = await openCore(host, () => new ScratchEnvironment({ cwd: directory }));
  try {
    const code = 'text(await tools.read({path:"/aimo/artifacts/artifact/1/file.txt"}));';
    const granted = await runtime.call('codemode', { code });
    assert.equal(granted.isError, false);
    assert.ok(JSON.stringify(granted.content).includes('authorized artifact'));
    authorized = false;
    const revoked = await runtime.call('codemode', { code });
    assert.equal(revoked.isError, true);
    assert.ok(JSON.stringify(revoked.content).includes('Revoked'));
    assert.ok(!JSON.stringify(revoked.content).includes('authorized artifact'));
    assert.equal(requests.length, 2);
    assert.ok(requests.every(callId => /#1$/.test(callId)));
    assert.equal(JSON.parse(await readFile(join(directory, 'scratch/codemode/call-1.journal.json'), 'utf8')).callId, 'call-1');
  } finally { await runtime.close(); }
}));
