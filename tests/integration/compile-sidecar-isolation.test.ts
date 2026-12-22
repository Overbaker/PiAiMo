// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveCompileSidecar } from '../../apps/cloud/src/subagents/compile-sidecar.js';

/**
 * The compile check exists to tell a worker whether its candidate would build. It must never be a way
 * to run the candidate: a worker that cannot be trusted to write correct code cannot be trusted to
 * write harmless code either. These cases give the sidecar a candidate whose *executed* behaviour
 * would be unmistakable — read `/etc/passwd`, write a marker file, open a TCP connection to a socket
 * this test is listening on — and assert that a verdict comes back while none of that happens.
 */
const releaseRoot = process.env.AIMO_COMPILE_SIDECAR_RELEASE ?? '/opt/aimo/current';

function hostileCandidate(marker: string, port: number): string {
  return `using System;
using System.IO;
using System.Net.Sockets;
using Rhino;
using Rhino.Geometry;

public class HostileCandidate {
  public static void Main() {
    File.WriteAllText(@"${marker}", File.ReadAllText("/etc/passwd"));
    using var client = new TcpClient("127.0.0.1", ${port});
    client.GetStream().Write(new byte[] { 1 }, 0, 1);
    RhinoApp.WriteLine(new Point3d(0, 0, 0).ToString());
  }
}`;
}

/** A listener that records whether anything ever dialled it. */
async function listener(t: { after(fn: () => void): void }): Promise<{ port: number; connections: () => number }> {
  let connections = 0;
  const server = createServer(socket => { connections += 1; socket.destroy(); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return { port: (server.address() as { port: number }).port, connections: () => connections };
}

test('a hostile candidate is compiled and never executed', async t => {
  const resolution = resolveCompileSidecar(releaseRoot);
  if (resolution.status !== 'ready') {
    t.skip(`no built compile sidecar at ${releaseRoot} (${resolution.reason}); set AIMO_COMPILE_SIDECAR_RELEASE`);
    return;
  }
  const directory = mkdtempSync(join(tmpdir(), 'aimo-sidecar-isolation-'));
  t.after(() => { resolution.sidecar.close(); rmSync(directory, { recursive: true, force: true }); });
  const marker = join(directory, 'should-not-exist');
  const { port, connections } = await listener(t);

  const result = await resolution.sidecar.compile(hostileCandidate(marker, port), 'CSharpCode');

  assert.equal(result.validation, 'compiled', 'the candidate is valid C#: the check reports on it, it does not judge intent');
  assert.equal(existsSync(marker), false, 'compiling wrote no file the candidate would have written');
  assert.equal(connections(), 0, 'compiling opened no connection the candidate would have opened');
  assert.ok(result.references['RhinoCommon.dll'], 'the verdict names the reference set it was checked against');
});

/**
 * The case above proves the candidate did not run. This one audits the sidecar process itself, which
 * is the part an operator has to take on trust: over a whole compile it must touch nothing outside the
 * runtime and its own release, and open no socket at all.
 */
test('the sidecar process reads only its release and opens no socket', async t => {
  const resolution = resolveCompileSidecar(releaseRoot);
  if (resolution.status !== 'ready') { t.skip(`no built compile sidecar at ${releaseRoot}`); return; }
  resolution.sidecar.close();
  const strace = spawnSync('strace', ['-V'], { stdio: 'ignore' });
  if (strace.status !== 0) { t.skip('strace is not available to audit the process'); return; }

  const directory = mkdtempSync(join(tmpdir(), 'aimo-sidecar-audit-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const marker = join(directory, 'should-not-exist');
  const { port, connections } = await listener(t);

  // A launcher standing in for `dotnet`, so the audit needs no seam in the sidecar itself. It records
  // its own pid because strace ignores SIGTERM on purpose — so that a signal aimed at the process
  // group reaches the tracee — and SIGTERM is what `close()` sends. SIGKILL does end it, and
  // `--kill-on-exit` makes the kernel take the traced runtime down with it. Without that the runtime
  // outlives the suite, holding its stdio pipes open, and the test runner never exits.
  const trace = join(directory, 'trace');
  const pidFile = join(directory, 'pid');
  const launcher = join(directory, 'traced-dotnet');
  writeFileSync(launcher, `#!/bin/sh
echo $$ > ${pidFile}
exec strace -f -qq --kill-on-exit -o ${trace} -e trace=openat,socket,connect ${process.env.AIMO_DOTNET ?? 'dotnet'} "$@"
`, { mode: 0o755 });
  const traced = resolveCompileSidecar(releaseRoot, { dotnet: launcher, deadlineMs: 60_000 });
  let tracer = 0;
  t.after(() => { traced.sidecar.close(); if (tracer) { try { process.kill(tracer, 'SIGKILL'); } catch { /* already gone */ } } });

  const result = await traced.sidecar.compile(hostileCandidate(marker, port), 'CSharpCode');
  assert.equal(result.validation, 'compiled');
  assert.equal(connections(), 0);
  tracer = Number(readFileSync(pidFile, 'utf8').trim());
  traced.sidecar.close();
  process.kill(tracer, 'SIGKILL');
  await new Promise(resolve => setTimeout(resolve, 500));

  const lines = readFileSync(trace, 'utf8').split('\n');
  const opened = new Set(lines.filter(line => !line.includes('ENOENT'))
    .flatMap(line => line.match(/openat\([^,]+, "([^"]+)"/)?.slice(1, 2) ?? []));
  assert.ok(opened.size > 10, 'the trace captured the process, rather than being empty for some other reason');
  assert.equal([...opened].some(path => path.startsWith('/etc/passwd')), false, '`/etc/passwd` is never opened');
  // Everything the process may read: the .NET runtime, system libraries it links, its own release.
  const permitted = /^(\/usr\/|\/lib\/|\/proc\/|\/sys\/|\/dev\/|\/etc\/(ld\.so|localtime|nsswitch|ssl|ubuntu-fips)|\/opt\/aimo\/|\/tmp\/)/;
  const unexpected = [...opened].filter(path => !permitted.test(path) && !path.startsWith(releaseRoot));
  assert.deepEqual(unexpected, [], 'the sidecar read nothing outside the runtime and its release');
  assert.deepEqual(lines.filter(line => /\bsocket\(|\bconnect\(/.test(line)), [],
    'with diagnostics disabled the process opens no socket of any family, so there is none to explain away');
});
