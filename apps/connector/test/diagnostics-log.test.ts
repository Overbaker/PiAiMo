// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { DiagnosticsLog, connectorLogLimit, redactDiagnostics, writeDiagnostic } from '../src/diagnostics-log.js';
import { CloudArtifacts } from '../src/artifacts.js';

const fixture = JSON.parse(readFileSync(new URL('../../../TestSupport/diagnostics-redaction-cases.json', import.meta.url), 'utf8'));
for (const entry of fixture.cases) {
  test('shared redaction fixture: ' + entry.name, () => {
    assert.equal(redactDiagnostics(entry.input, fixture.home), entry.expected);
  });
}

test('redaction preserves valid JSON with embedded headers, escaped secrets and nested credential fields', () => {
  const source = { summary: 'Authorization: Bearer private-token\nCookie: session=private-cookie',
    chain: [{ message: JSON.stringify({ deviceCredential: 'escaped-"secret', refreshToken: 'refresh-secret' }) }],
    credentials: { deviceCredential: 'nested-secret' }, path: fixture.home + '\\Documents\\site.3dm',
    nextUser: fixture.home + '2\\Documents' };
  const result = JSON.parse(redactDiagnostics(JSON.stringify(source), fixture.home));
  assert.equal(result.summary, 'Authorization: [redacted]\nCookie: [redacted]');
  assert.deepEqual(JSON.parse(result.chain[0].message), { deviceCredential: '[redacted]', refreshToken: '[redacted]' });
  assert.equal(result.credentials, '[redacted]');
  assert.equal(result.path, '%USERPROFILE%\\Documents\\site.3dm');
  assert.equal(result.nextUser, source.nextUser);
});

test('rolling log timestamps and redacts every line and retains prior runs', () => {
  const root = mkdtempSync(join(tmpdir(), 'aimo-log-'));
  try {
    const logger = new DiagnosticsLog(() => root);
    logger.write('Authorization: Bearer private-token\nopened ' + homedir() + '/Documents/site.3dm\n');
    new DiagnosticsLog(() => root).write(JSON.stringify({ deviceCredential: 'device-secret' }));
    const lines = readFileSync(join(root, 'connector.log'), 'utf8').trim().split('\n');
    assert.equal(lines.length, 3);
    for (const line of lines) assert.match(line, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z /);
    assert.ok(lines[0]!.includes('Authorization: [redacted]'));
    assert.ok(lines[1]!.includes('%USERPROFILE%'));
    assert.ok(lines[2]!.includes('"deviceCredential":"[redacted]"'));
    assert.equal(logger.failureCount, 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('rolling log keeps at most five files of 2 MiB, including oversized Unicode lines', () => {
  const root = mkdtempSync(join(tmpdir(), 'aimo-log-rotation-'));
  try {
    const logger = new DiagnosticsLog(() => root);
    for (let index = 0; index < 8; index++) logger.write('row ' + index + ' ' + '界'.repeat(connectorLogLimit));
    const files = readdirSync(root).sort();
    assert.deepEqual(files, ['connector.log', 'connector.log.1', 'connector.log.2', 'connector.log.3', 'connector.log.4']);
    let total = 0;
    for (const file of files) {
      const size = statSync(join(root, file)).size; total += size;
      assert.ok(size <= connectorLogLimit);
      const contents = readFileSync(join(root, file), 'utf8');
      assert.ok(!contents.includes('\ufffd'));
      assert.ok(contents.endsWith('\n'));
    }
    assert.ok(total <= 5 * connectorLogLimit);
    assert.match(readFileSync(join(root, 'connector.log'), 'utf8'), /row 7 /);
    assert.match(readFileSync(join(root, 'connector.log.4'), 'utf8'), /row 3 /);
    assert.equal(logger.failureCount, 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('unset environment writes no file and stderr remains byte-for-byte unchanged', context => {
  const prior = process.env.AIMO_CONNECTOR_LOG_DIR;
  const root = mkdtempSync(join(tmpdir(), 'aimo-log-disabled-'));
  const originalDirectory = process.cwd();
  const writes: string[] = [];
  context.mock.method(process.stderr, 'write', (text: string) => { writes.push(text); return false; });
  delete process.env.AIMO_CONNECTOR_LOG_DIR;
  try {
    process.chdir(root);
    assert.equal(writeDiagnostic('Authorization: Bearer raw-token\n'), false);
    assert.deepEqual(writes, ['Authorization: Bearer raw-token\n']);
    assert.deepEqual(readdirSync(root), []);
  } finally {
    process.chdir(originalDirectory);
    if (prior === undefined) delete process.env.AIMO_CONNECTOR_LOG_DIR; else process.env.AIMO_CONNECTOR_LOG_DIR = prior;
    rmSync(root, { recursive: true, force: true });
  }
});

test('write failures are swallowed and counted', () => {
  const root = mkdtempSync(join(tmpdir(), 'aimo-log-failure-'));
  try {
    const blocked = join(root, 'file'); writeFileSync(blocked, 'not a directory');
    const logger = new DiagnosticsLog(() => blocked);
    assert.doesNotThrow(() => logger.write('one'));
    assert.doesNotThrow(() => logger.write('two'));
    assert.equal(logger.failureCount, 2);
    assert.deepEqual(readdirSync(root), ['file']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('transport timing writes the same JSON to stderr and the rolling log', context => {
  const prior = process.env.AIMO_CONNECTOR_LOG_DIR;
  const root = mkdtempSync(join(tmpdir(), 'aimo-log-timing-'));
  const writes: string[] = [];
  context.mock.method(process.stderr, 'write', (text: string) => { writes.push(text); return true; });
  process.env.AIMO_CONNECTOR_LOG_DIR = root;
  try {
    const event = { kind: 'connector.http' as const, phase: 'response_headers' as const, method: 'POST', durationMs: 42, status: 200 };
    const artifacts = new CloudArtifacts('https://cloud.test', 'credential', join(root, 'workspace'), undefined as never);
    artifacts.onHttpTiming(event);
    assert.deepEqual(writes, [JSON.stringify(event) + '\n']);
    assert.deepEqual(JSON.parse(readFileSync(join(root, 'connector.log'), 'utf8').slice(25)), event);
  } finally {
    if (prior === undefined) delete process.env.AIMO_CONNECTOR_LOG_DIR; else process.env.AIMO_CONNECTOR_LOG_DIR = prior;
    rmSync(root, { recursive: true, force: true });
  }
});
