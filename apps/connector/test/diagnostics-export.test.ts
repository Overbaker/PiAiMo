// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs, { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { PassThrough } from 'node:stream';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { collectConnectorDiagnostics, connectorExportBudget } from '../src/diagnostics-export.js';
import { Journal } from '../src/journal.js';
import { LauncherController, launcherProtocol, parseLauncherCommand, type ConnectorView, type LauncherService } from '../src/launcher-protocol.js';
import { ConnectorFailure, type ConnectorDiagnostic } from '../src/errors.js';
import { runManaged } from '../src/managed.js';
import { ConnectorChannel } from '../src/channel.js';
import { ownerIdentity, privateDirectory, privateWrite } from '../src/security.js';

const command = () => ({ schemaVersion: launcherProtocol, requestId: randomUUID(), action: 'collect_diagnostics' as const });
const view: ConnectorView = { phase: 'offline', paired: true, cloudUrl: 'https://cloud.test', deviceId: 'device-one', activeExecutions: 0, errorCode: null };
const source = (journal?: Journal): LauncherService => ({ snapshot: () => view,
  collectDiagnostics: async () => collectConnectorDiagnostics(view, journal),
  login: async () => { throw new Error('Unexpected login'); }, pair: async () => { throw new Error('Unexpected pairing'); },
  connect: async () => { throw new Error('Unexpected connection'); }, beginStop: () => {}, disconnect: async () => {}, close: async () => {} });
function logDirectory(directory: string | undefined): () => void {
  const prior = process.env.AIMO_CONNECTOR_LOG_DIR;
  if (directory === undefined) delete process.env.AIMO_CONNECTOR_LOG_DIR; else process.env.AIMO_CONNECTOR_LOG_DIR = directory;
  return () => { if (prior === undefined) delete process.env.AIMO_CONNECTOR_LOG_DIR; else process.env.AIMO_CONNECTOR_LOG_DIR = prior; };
}

test('collection keeps the newest whole records within the export budget, one per line', async () => {
  const root = mkdtempSync(join(tmpdir(), 'aimo-export-budget-'));
  const restore = logDirectory(root);
  const records = Array.from({ length: 500 }, (_, index): ConnectorDiagnostic => ({ traceId: randomUUID(), recordedAt: new Date(1_700_000_000_000 - index).toISOString(),
    cause: 'unknown', dispatched: false, code: 'big_' + index, summary: 'row ' + index, chain: [{ name: 'Error', message: 'host said no. '.repeat(600), stack: 'at frame (x). '.repeat(1100) }] }));
  try {
    collectConnectorDiagnostics(view, { recentDiagnostics: () => records }, 256 * 1024);
    const bytes = readFileSync(join(root, 'connector-diagnostics.json'), 'utf8');
    const fragment = JSON.parse(bytes);
    assert.ok(Buffer.byteLength(bytes) <= 256 * 1024 + 4096);
    assert.equal(connectorExportBudget, 4 * 1024 * 1024);
    assert.ok(fragment.omitted > 0);
    assert.equal(fragment.diagnostics.length + fragment.omitted, 500);
    assert.equal(fragment.diagnostics[0].code, 'big_0');
    assert.ok(bytes.split('\n').length > fragment.diagnostics.length);
  } finally { restore(); rmSync(root, { recursive: true, force: true }); }
});

test('collect_diagnostics parser accepts only the existing non-pair key set', () => {
  const valid = command();
  assert.deepEqual(parseLauncherCommand(JSON.stringify(valid)), valid);
  for (const invalid of [{ ...valid, directory: '/tmp' }, { ...valid, pairingCode: 'c'.repeat(43) }, { ...valid, action: 'unknown' }])
    assert.throws(() => parseLauncherCommand(JSON.stringify(invalid)), /Launcher command is invalid/);
  assert.throws(() => parseLauncherCommand(JSON.stringify(valid).replace('{', '{"action":"collect_diagnostics",')));
});

test('collection without a log directory returns diagnostics_unavailable before reading the journal', async () => {
  const restore = logDirectory(undefined);
  try {
    const request = command();
    const journal = { recentDiagnostics: () => { throw new Error('Unexpected journal read'); } };
    assert.throws(() => collectConnectorDiagnostics(view, journal), error => error instanceof ConnectorFailure && error.code === 'diagnostics_unavailable');
    assert.deepEqual(await new LauncherController(source(), () => {}).execute(request),
      { requestId: request.requestId, ok: false, errorCode: 'diagnostics_unavailable' });
  } finally { restore(); }
});

test('collection exports only the latest 500 rows with both JSON sanitization and secret redaction', async context => {
  const root = mkdtempSync(join(tmpdir(), 'aimo-export-'));
  const restore = logDirectory(join(root, 'logs'));
  const journal = new Journal(join(root, 'journal.sqlite'), 'diagnostics-test', true);
  context.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected network request'); });
  try {
    for (let index = 0; index < 505; index++) {
      const diagnostic: ConnectorDiagnostic = { traceId: randomUUID(), recordedAt: new Date(1_700_000_000_000 + index).toISOString(),
        cause: 'unknown', dispatched: false, code: 'test_' + index,
        summary: 'row ' + index + ' bearer private-token',
        chain: [{ name: 'Error', message: JSON.stringify({ deviceCredential: 'device-secret', refreshToken: 'refresh-secret',
          uploadTicket: 'ticket-secret', cookie: 'cookie-secret' }), stack: 'opened ' + homedir() + '/private/file.3dm; code ' + 'p'.repeat(43) }] };
      journal.saveDiagnostic(diagnostic);
    }
    assert.equal(journal.recentDiagnostics(5000).length, 500);
    assert.equal(journal.recentDiagnostics(-1).length, 0);
    const request = command();
    assert.deepEqual(await new LauncherController(source(journal), () => {}).execute(request),
      { requestId: request.requestId, ok: true, errorCode: null });
    const bytes = readFileSync(join(root, 'logs', 'connector-diagnostics.json'), 'utf8');
    const fragment = JSON.parse(bytes);
    assert.equal(fragment.schemaVersion, 'aimo.connector.diagnostics/v1');
    assert.ok(Number.isFinite(Date.parse(fragment.generatedAt)));
    assert.deepEqual(fragment.view, view);
    assert.equal(fragment.diagnostics.length, 500);
    assert.equal(fragment.diagnostics[0].code, 'test_504');
    assert.equal(fragment.diagnostics[499].code, 'test_5');
    for (const secret of ['private-token', 'device-secret', 'refresh-secret', 'ticket-secret', 'cookie-secret', homedir(), 'p'.repeat(43)])
      assert.equal(bytes.includes(secret), false, secret);
    assert.ok(bytes.includes('[local path]'));
    assert.ok(bytes.includes('[redacted]'));
    assert.deepEqual(readdirSync(join(root, 'logs')), ['connector-diagnostics.json']);
    assert.ok(journal.diagnostic(fragment.diagnostics[0].traceId)!.summary.includes('private-token'));
  } finally { journal.close(); restore(); rmSync(root, { recursive: true, force: true }); }
});

test('export failures return a public failure code and preserve the previous atomic export', async context => {
  const root = mkdtempSync(join(tmpdir(), 'aimo-export-failure-'));
  const restore = logDirectory(root);
  const filename = join(root, 'connector-diagnostics.json');
  writeFileSync(filename, 'previous export');
  context.mock.method(fs, 'renameSync', () => { throw new Error('private-path-and-token'); });
  syncBuiltinESMExports();
  try {
    const request = command();
    assert.deepEqual(await new LauncherController(source(), () => {}).execute(request),
      { requestId: request.requestId, ok: false, errorCode: 'connector_control_failed' });
    assert.equal(readFileSync(filename, 'utf8'), 'previous export');
    assert.deepEqual(readdirSync(root), ['connector-diagnostics.json']);
  } finally { context.mock.restoreAll(); syncBuiltinESMExports(); restore(); rmSync(root, { recursive: true, force: true }); }
});

test('unpaired managed mode collects an empty fragment without any network or connection', async context => {
  const root = mkdtempSync(join(tmpdir(), 'aimo-export-unpaired-'));
  const restore = logDirectory(join(root, 'logs'));
  const input = new PassThrough(), output = new PassThrough(); const frames: any[] = [];
  context.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected network request'); });
  context.mock.method(ConnectorChannel.prototype, 'run', async () => { throw new Error('Unexpected connection'); });
  output.on('data', chunk => frames.push(...chunk.toString().trim().split('\n').map((line: string) => JSON.parse(line))));
  const running = runManaged({ directory: join(root, 'device'), ownerLockRoot: join(root, 'owner'), cloudUrl: 'https://cloud.test', ownerPid: process.pid }, input, output);
  try {
    const request = command();
    input.write(JSON.stringify(request) + '\n');
    input.write(JSON.stringify({ schemaVersion: launcherProtocol, requestId: randomUUID(), action: 'shutdown' }) + '\n');
    await running;
    assert.ok(frames.some(frame => frame.kind === 'reply' && frame.requestId === request.requestId && frame.ok));
    const fragment = JSON.parse(readFileSync(join(root, 'logs', 'connector-diagnostics.json'), 'utf8'));
    assert.equal(fragment.view.phase, 'unpaired'); assert.equal(fragment.view.paired, false);
    assert.equal(fragment.view.deviceId, null); assert.deepEqual(fragment.diagnostics, []);
    assert.equal(existsSync(join(root, 'device', 'journal.sqlite')), false);
  } finally { input.end(); await running; input.destroy(); output.destroy(); restore(); rmSync(root, { recursive: true, force: true }); }
});

test('disconnected managed mode reads the retained journal without reconnecting', async context => {
  const root = mkdtempSync(join(tmpdir(), 'aimo-export-disconnected-'));
  const restore = logDirectory(join(root, 'logs'));
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  context.mock.method(childProcess, 'execFileSync', (executable: string) => {
    if (executable.endsWith('whoami.exe')) return '"fixture","S-1-5-21-1234"';
    assert.ok(executable.endsWith('powershell.exe')); return Buffer.alloc(0);
  });
  syncBuiltinESMExports();
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
  const directory = privateDirectory(join(root, 'device'));
  const credentials = { deviceId: randomUUID(), deviceCredential: 'c'.repeat(43), channelUrl: 'wss://cloud.test/connector/v1/channel', protocolVersion: 'aimo/v1' };
  const identity = 'retained-diagnostics';
  const journal = new Journal(join(directory, 'journal.sqlite'), identity, true);
  journal.saveDiagnostic({ traceId: randomUUID(), recordedAt: new Date().toISOString(), cause: 'unknown', dispatched: false,
    code: 'offline_failure', summary: 'bearer old-secret', chain: [] }); journal.close();
  privateWrite(join(directory, 'pairing.json'), JSON.stringify({ cloudUrl: 'https://cloud.test', journalIdentity: identity, owner: ownerIdentity(), credentials }));
  let connections = 0;
  context.mock.method(ConnectorChannel.prototype, 'run', async () => { connections++; throw new ConnectorFailure('protocol_incompatible', 'offline'); });
  context.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected network request'); });
  const input = new PassThrough(), output = new PassThrough(); const frames: any[] = [];
  const request = command();
  let requested = false;
  output.on('data', chunk => {
    const next = chunk.toString().trim().split('\n').map((line: string) => JSON.parse(line)); frames.push(...next);
    if (!requested && next.some(frame => frame.kind === 'state' && frame.phase === 'failed')) {
      requested = true; input.write(JSON.stringify(request) + '\n');
    }
    if (next.some(frame => frame.kind === 'reply' && frame.requestId === request.requestId)) input.end();
  });
  const running = runManaged({ directory, ownerLockRoot: join(root, 'owner'), cloudUrl: 'https://cloud.test', ownerPid: process.pid }, input, output);
  try {
    await running;
    assert.ok(frames.some(frame => frame.kind === 'reply' && frame.requestId === request.requestId && frame.ok));
    const fragment = JSON.parse(readFileSync(join(root, 'logs', 'connector-diagnostics.json'), 'utf8'));
    assert.equal(fragment.view.phase, 'failed'); assert.equal(fragment.view.paired, true);
    assert.equal(fragment.view.errorCode, 'protocol_incompatible');
    assert.equal(fragment.diagnostics[0].code, 'offline_failure');
    assert.equal(fragment.diagnostics[0].summary, 'bearer [redacted]');
    assert.equal(connections, 1);
  } finally {
    input.end(); await running; input.destroy(); output.destroy(); restore();
    Object.defineProperty(process, 'platform', platform); context.mock.restoreAll(); syncBuiltinESMExports();
    rmSync(root, { recursive: true, force: true });
  }
});
