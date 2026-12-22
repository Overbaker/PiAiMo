// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DockerConversationRunner, dockerEnvironmentDirectory } from '../src/environment/docker-runner.js';
import type { DockerCommandOptions } from '../src/environment/docker-rpc.js';
import type { ConversationContainer } from '../src/environment/contract.js';

export async function dockerFixture(directory: string) {
  const container: ConversationContainer = { id: 'docker-fixture', cwd: '/project', mounts: [
    { source: join(directory, 'project'), target: '/project', readOnly: false },
    { source: join(directory, 'scratch'), target: '/scratch', readOnly: false },
    { source: join(directory, 'skills'), target: '/aimo/skills/hash', readOnly: true },
    { source: join(directory, 'host'), target: '/aimo/host/snapshot', readOnly: true },
    { source: join(directory, 'pages'), target: '/aimo/conversation', readOnly: true },
  ] };
  for (const mount of container.mounts) await mkdir(mount.source, { recursive: true });
  const commands: { argv: string[]; options?: DockerCommandOptions }[] = [];
  const runner = new DockerConversationRunner({
    check: async () => {}, configure: async () => {}, close: async () => {},
    exec: async (_id, argv, options) => {
      commands.push({ argv, options });
      const mountArgs = container.mounts.flatMap(mount => [mount.readOnly ? '--ro-bind' : '--bind', mount.source, mount.target]);
      const child = spawn('/usr/bin/bwrap', ['--unshare-all', '--die-with-parent', '--new-session',
        '--ro-bind', '/usr', '/usr', '--ro-bind', '/usr/local', '/usr/local', '--ro-bind', '/lib', '/lib', '--ro-bind', '/lib64', '/lib64',
        '--symlink', 'usr/bin', '/bin', '--dev', '/dev', '--dir', '/tmp', '--dir', '/aimo/runtime', '--ro-bind', dockerEnvironmentDirectory, '/aimo/runtime/env',
        ...mountArgs, '--chdir', '/project', '--', ...argv], { env: { PATH: '/usr/local/bin:/usr/bin:/bin' }, stdio: ['pipe', 'pipe', 'pipe'] });
      const stdout: Buffer[] = [], stderr: Buffer[] = [];
      child.stdout.on('data', (chunk: Buffer) => { stdout.push(chunk); options?.onStdout?.(chunk); });
      child.stderr.on('data', (chunk: Buffer) => { stderr.push(chunk); options?.onStderr?.(chunk); });
      const abort = () => child.kill('SIGKILL');
      options?.signal?.addEventListener('abort', abort, { once: true });
      child.stdin.on('error', () => {});
      const input = options?.stdin;
      if (input && typeof input !== 'string') {
        void (async () => { for await (const chunk of input) { if (child.stdin.destroyed) break; child.stdin.write(chunk); } child.stdin.end(); })();
      } else child.stdin.end(input);
      return new Promise((resolve, reject) => {
        child.on('error', reject);
        child.on('close', code => {
          options?.signal?.removeEventListener('abort', abort);
          resolve({ exitCode: code, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr), timedOut: false });
        });
      });
    },
  });
  return { container, runner, commands };
}
