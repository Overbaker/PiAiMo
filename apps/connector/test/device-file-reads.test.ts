// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// design-workflow 8.6: the Connector hashes the exact saved file it hands to the host and reports it with the result.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertContract } from '@aimo/contracts/executor';
import { readDeviceFile, stableDeviceFileReads } from '../src/device-file-reads.js';
import { RouterAdapter } from '../src/router.js';
import type { RouterPort } from '../src/router.js';
import { DocumentPathLedger } from '../src/document-paths.js';
import { DeviceSession } from '../src/channel.js';
import { hostId, documentId, FakeArtifacts, harness, submit, success } from './helpers.js';

const slot = { kind: 'parameter' as const, pointer: '/Path' };
const sha = (bytes: string) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');

function directory(t: Parameters<Parameters<typeof test>[1]>[0]) {
  const path = mkdtempSync(join(tmpdir(), 'aimo-device-file-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

test('8.6 a device file is hashed exactly, and a missing file is left for the host to report', async t => {
  const root = directory(t), file = join(root, 'site.3dm');
  writeFileSync(file, 'rhino model bytes');
  const read = await readDeviceFile(slot, file);
  assert.equal(read?.version.sha256, sha('rhino model bytes'));
  assert.equal(read?.version.size, Buffer.byteLength('rhino model bytes'));
  assert.equal(read?.path, file);
  assertContract('DeviceFileRead', read);
  assert.equal(await readDeviceFile(slot, join(root, 'missing.3dm')), undefined);
  assert.equal(await readDeviceFile(slot, root), undefined, 'a directory is not a saved file');
});

test('8.6 a file changed after the host used it has no provable version and is not reported', async t => {
  const root = directory(t), file = join(root, 'site.3dm'), kept = join(root, 'kept.3dm');
  writeFileSync(file, 'version one'); writeFileSync(kept, 'unchanged');
  const reads = [(await readDeviceFile(slot, file))!, (await readDeviceFile({ ...slot, stepIndex: 1 }, kept))!];
  writeFileSync(file, 'version two, edited while the host had it');
  utimesSync(file, new Date(), new Date(Date.now() + 5000));
  assert.deepEqual((await stableDeviceFileReads(reads)).map(read => read.path), [kept]);
  rmSync(kept);
  assert.deepEqual(await stableDeviceFileReads(reads), []);
});

class OpenRouter implements RouterPort {
  status = async () => ({ State: 'Ready' });
  listInstances = async () => [{ HostInstanceId: hostId, Kind: 'Rhino', State: 'Ready', Documents: [{ DocumentId: documentId, DisplayName: 'Site' }], Lanes: [{ Name: 'AiMo.Rhino', State: 'Ready' }, { Name: 'AiMo.Grasshopper', State: 'NotAdvertised' }] }];
  describeCapabilities = async () => ({ CatalogHash: 'router-only', Operations: [] });
  execute = async () => ({ ...success(), Payload: { CatalogHash: 'observed', Operations: [{ Name: 'open_document', Version: '1.0.0', Scope: 'RhinoDocument', ParameterSchema: JSON.stringify({ type: 'object', additionalProperties: false, properties: { Path: { type: 'string' } }, required: ['Path'] }), ResultSchema: '{"type":"object"}' }] } });
  sequence = async () => ({ Ok: true });
  compose = async () => ({ Ok: true });
  getRun = async () => ({});
  cancelRun = async () => 'CancelAccepted';
}

test('8.6 opening a reported saved path records the hash of exactly that file in the prepared request', async t => {
  const root = directory(t), file = join(root, 'site.3dm');
  writeFileSync(file, 'saved site model');
  const ledger = new DocumentPathLedger(); ledger.observe([file]);
  const adapter = new RouterAdapter('device-one', new OpenRouter(), new FakeArtifacts(), ledger);
  const input = await submit({ target: { kind: 'host_selector', deviceId: 'device-one', hostInstanceId: hostId, targetKind: 'Rhino', scope: 'RhinoDocument', documentId }, operationOrCode: { kind: 'operation', name: 'open_document', version: '1.0.0', parameters: { Path: '' } }, deviceFileInputs: [{ slot, path: file }] });
  const prepared = await adapter.prepare(input, randomUUID());
  assert.equal((prepared.request.parameters as { Path: string }).Path, file);
  assert.deepEqual(prepared.deviceFileReads?.map(read => [read.path, read.slot, read.version.sha256]), [[file, slot, sha('saved site model')]]);
  // A path this device never reported is refused before anything is read.
  await assert.rejects(adapter.prepare(await submit({ ...input, executionId: randomUUID(), deviceFileInputs: [{ slot, path: join(root, 'other.3dm') }] }), randomUUID()), /not reported by this device/);
});

test('8.6 the engine reports stable reads with a successful result; an older Cloud never receives the field', async t => {
  const h = harness();
  t.after(() => h.close());
  const file = join(h.directory, 'site.3dm');
  writeFileSync(file, 'saved site model');
  const read = (await readDeviceFile(slot, file))!;
  const prepare = h.adapter.prepare.bind(h.adapter);
  h.adapter.prepare = async (submitted, runId) => ({ ...await prepare(submitted, runId), deviceFileReads: [read] });
  const input = await submit();
  await h.engine.submit(input);
  await h.engine.drain();
  const final = h.journal.get(input.executionId)!.result!;
  assert.equal(final.snapshot.resultCompleteness, 'complete');
  assert.deepEqual(final.deviceFileReads, [read]);
  assertContract('ExecutionResult', final);
  // A file changed after the host used it is not reported with the result.
  writeFileSync(file, 'edited after the open');
  utimesSync(file, new Date(), new Date(Date.now() + 5000));
  const changed = await submit();
  await h.engine.submit(changed);
  await h.engine.drain();
  assert.equal(h.journal.get(changed.executionId)!.result!.deviceFileReads, undefined);
  // The device session strips the field unless the Cloud advertised it accepts it.
  const sent: string[] = [];
  const options = { credentials: { deviceId: 'device-one' } as never, cloudUrl: 'wss://cloud', connectorInstanceId: randomUUID(), engine: h.engine };
  const welcome = { schemaVersion: 'aimo/handshake/v1', kind: 'welcome', deviceId: 'device-one', protocolVersion: 'aimo/v1', connectionEpoch: randomUUID(), heartbeatIntervalMs: 15000, maxMessageBytes: 4194304, serverTime: new Date().toISOString() };
  const older = new DeviceSession(options, text => sent.push(text));
  older.welcome(welcome);
  older.send('execution.result', final);
  assert.equal(JSON.parse(sent.at(-1)!).payload.deviceFileReads, undefined);
  assert.deepEqual(h.journal.get(input.executionId)!.result!.deviceFileReads, [read], 'stripping never mutates the journal');
  older.close();
  const current = new DeviceSession(options, text => sent.push(text));
  current.welcome({ ...welcome, connectionEpoch: randomUUID(), acceptsDeviceFileReads: true });
  current.send('execution.result', final);
  assert.deepEqual(JSON.parse(sent.at(-1)!).payload.deviceFileReads, [read]);
  current.close();
});
