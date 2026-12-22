// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { runManaged } from '../src/managed.js';
import { launcherProtocol } from '../src/launcher-protocol.js';
import { ConnectorChannel } from '../src/channel.js';
import { ConnectorFailure } from '../src/errors.js';
import { Journal } from '../src/journal.js';
import { ownerIdentity, privateDirectory, privateWrite } from '../src/security.js';
import { readPairing } from '../src/runtime.js';

for (const code of ['device_revoked', 'device_unauthorized', 'protocol_incompatible']) {
  test(`managed ${code} preserves old records and only authorization failures enable pairing again`, async context => {
    const root = mkdtempSync(join(tmpdir(), 'aimo-managed-reauthorize-'));
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    context.mock.method(childProcess, 'execFileSync', (executable: string) => {
      if (executable.endsWith('whoami.exe')) return '"fixture","S-1-5-21-1234"';
      assert.ok(executable.endsWith('powershell.exe'));
      return Buffer.alloc(0);
    });
    syncBuiltinESMExports();
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    const directory = privateDirectory(join(root, 'device'));
    const input = new PassThrough(), output = new PassThrough();
    const credentials = { deviceId: randomUUID(), deviceCredential: 'a'.repeat(43),
      channelUrl: 'wss://cloud.test/connector/v1/channel', protocolVersion: 'aimo/v1' };
    const identity = credentials.deviceId + ':' + randomUUID();
    const journal = new Journal(join(directory, 'journal.sqlite'), identity, true);
    const oldExecution = randomUUID(); journal.cancel(oldExecution); journal.close();
    privateWrite(join(directory, 'pairing.json'), JSON.stringify({ cloudUrl: 'https://cloud.test',
      journalIdentity: identity, owner: ownerIdentity(), credentials }));
    const savedBytes = readFileSync(join(directory, 'pairing.json'));
    let attempts = 0;
    context.mock.method(ConnectorChannel.prototype, 'run', async () => {
      if (++attempts === 1) throw new ConnectorFailure(code, 'Fixture rejection.', 'auth');
    });
    const replacement = { ...credentials, deviceId: randomUUID(), deviceCredential: 'b'.repeat(43) };
    context.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify(replacement)));
    const frames: any[] = [];
    const awaitFrame = (predicate: (frame: any) => boolean) => new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { output.off('data', check); reject(new Error('Missing managed state')); }, 2000);
      const check = () => { if (frames.some(predicate)) { clearTimeout(timer); output.off('data', check); resolve(); } };
      output.on('data', check); check();
    });
    output.on('data', chunk => { frames.push(...chunk.toString().trim().split('\n').map((line: string) => JSON.parse(line))); });
    const running = runManaged({ directory, ownerLockRoot: join(root, 'owner'), cloudUrl: 'https://cloud.test', ownerPid: process.pid }, input, output);
    void running.catch(() => {});
    try {
      const revoked = code === 'device_unauthorized';
      await awaitFrame(frame => frame.kind === 'state' && frame.errorCode === code && frame.phase === (revoked ? 'unpaired' : 'failed'));
      const archives = readdirSync(root).filter(name => name.startsWith('device.revoked-'));
      assert.equal(archives.length, revoked ? 1 : 0);
      const retained = revoked ? join(root, archives[0]!) : directory;
      assert.deepEqual(readFileSync(join(retained, 'pairing.json')), savedBytes);
      const oldJournal = new Journal(join(retained, 'journal.sqlite'), identity);
      try { assert.ok(oldJournal.get(oldExecution)); } finally { oldJournal.close(); }
      const requestId = randomUUID();
      input.write(JSON.stringify({ schemaVersion: launcherProtocol, requestId, action: 'pair', pairingId: randomUUID(), pairingCode: 'c'.repeat(43) }) + '\n');
      await awaitFrame(frame => frame.kind === 'reply' && frame.requestId === requestId);
      const reply = frames.find(frame => frame.kind === 'reply' && frame.requestId === requestId);
      assert.equal(reply.ok, revoked);
      if (revoked) {
        const saved = readPairing(directory); assert.equal(saved.credentials.deviceId, replacement.deviceId);
        const fresh = new Journal(join(directory, 'journal.sqlite'), saved.journalIdentity);
        try { assert.deepEqual(fresh.all(), []); } finally { fresh.close(); }
      } else assert.equal(reply.errorCode, 'already_initialized');
      assert.ok(!JSON.stringify(frames).includes(credentials.deviceCredential));
    } finally {
      input.end(); await running; input.destroy(); output.destroy();
      Object.defineProperty(process, 'platform', platform);
      context.mock.restoreAll(); syncBuiltinESMExports(); rmSync(root, { recursive: true, force: true });
    }
  });
}

test('a second managed process reports external ownership without releasing the original lock', async () => {
  const root = mkdtempSync(join(tmpdir(), 'aimo-managed-external-'));
  const input = new PassThrough(), output = new PassThrough();
  const duplicateInput = new PassThrough(), duplicateOutput = new PassThrough();
  let text = '';
  output.resume(); duplicateOutput.on('data', chunk => { text += chunk.toString(); });
  const options = { directory: join(root, 'device'), ownerLockRoot: join(root, 'owner'),
    cloudUrl: 'https://cloud.test', ownerPid: process.pid };
  const original = runManaged(options, input, output);
  try {
    await runManaged({ ...options, directory: join(root, 'duplicate') }, duplicateInput, duplicateOutput);
    const frames = text.trim().split('\n').map(line => JSON.parse(line));
    assert.equal(frames.length, 1); assert.equal(frames[0].phase, 'external');
    assert.equal(frames[0].errorCode, 'connector_already_running');
    assert.equal(existsSync(join(root, 'owner', 'connector.lock')), true);
    assert.equal(existsSync(join(root, 'duplicate', 'journal.sqlite')), false);
    input.end(); await original;
    assert.equal(existsSync(join(root, 'owner', 'connector.lock')), false);
  } finally {
    input.end(); await original;
    input.destroy(); output.destroy(); duplicateInput.destroy(); duplicateOutput.destroy();
    rmSync(root, { recursive: true, force: true });
  }
});

test('managed startup, status and shutdown leave unpaired storage without a credential or owner lock', async () => {
  const root = mkdtempSync(join(tmpdir(), 'aimo-managed-'));
  const input = new PassThrough(); const output = new PassThrough(); let text = '';
  output.on('data', chunk => { text += chunk.toString(); });
  try {
    const run = runManaged({ directory: join(root, 'device'), ownerLockRoot: join(root, 'owner'),
      cloudUrl: 'https://cloud.test', ownerPid: process.pid }, input, output);
    const status = randomUUID(), shutdown = randomUUID();
    input.write(JSON.stringify({ schemaVersion: launcherProtocol, requestId: status, action: 'status' }) + '\n');
    input.write(JSON.stringify({ schemaVersion: launcherProtocol, requestId: shutdown, action: 'shutdown' }) + '\n');
    await run;
    const frames = text.trim().split('\n').map(line => JSON.parse(line));
    assert.ok(frames.some(frame => frame.kind === 'state' && frame.phase === 'unpaired'));
    assert.ok(frames.some(frame => frame.kind === 'reply' && frame.requestId === shutdown && frame.ok));
    frames.forEach((frame, index) => {
      assert.equal(frame.sequence, index + 1); assert.equal(frame.processId, process.pid);
      assert.equal(frame.ownerProcessId, process.pid); assert.equal(frame.schemaVersion, launcherProtocol);
    });
    assert.equal(existsSync(join(root, 'device', 'pairing.json')), false);
    assert.equal(existsSync(join(root, 'owner', 'connector.lock')), false);
  } finally { input.destroy(); output.destroy(); rmSync(root, { recursive: true, force: true }); }
});
test('closing owner input stops managed mode without exposing malformed input', async () => {
  const root = mkdtempSync(join(tmpdir(), 'aimo-managed-eof-'));
  const input = new PassThrough(), output = new PassThrough(); let text = '';
  output.on('data', chunk => { text += chunk.toString(); });
  try {
    const run = runManaged({ directory: join(root, 'device'), ownerLockRoot: join(root, 'owner'),
      cloudUrl: 'https://cloud.test', ownerPid: process.pid }, input, output);
    input.end(); await run;
    assert.match(text, /"phase":"stopped"/);
    assert.equal(existsSync(join(root, 'owner', 'connector.lock')), false);
  } finally { input.destroy(); output.destroy(); rmSync(root, { recursive: true, force: true }); }
});
