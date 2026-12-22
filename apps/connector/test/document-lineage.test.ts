// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { DiscoveryResult } from '@aimo/contracts/executor';
import { RouterAdapter, documentFileInfo, type FileStat, type RouterPort } from '../src/router.js';
import { DeviceSession } from '../src/channel.js';
import { FakeArtifacts } from './helpers.js';

const hostId = randomUUID();
function router(documents: Record<string, unknown>[]): RouterPort {
  return {
    status: async () => ({ State: 'Listening' }),
    listInstances: async () => [{ HostInstanceId: hostId, Kind: 'Rhino', State: 'Ready', Documents: documents, Lanes: [{ Name: 'AiMo.Rhino', State: 'Ready' }] }],
    describeCapabilities: async () => ({ Operations: [] }),
  } as unknown as RouterPort;
}
const errno = (code: string) => Object.assign(new Error(code), { code });

test('discovery adds the host unsaved flag and stat-only metadata for reported saved paths', async () => {
  const statted: string[] = [];
  const statFile: FileStat = async path => { statted.push(path); return { size: 2048, mtime: new Date('2026-10-05T07:58:00.000Z') }; };
  const saved = randomUUID(), unsaved = randomUUID();
  const adapter = new RouterAdapter('device-one', router([
    { DocumentId: saved, DisplayName: 'tower.3dm', SolverState: 'Idle', FilePath: 'D:\\proj\\tower.3dm', Modified: true },
    { DocumentId: unsaved, DisplayName: 'Untitled', SolverState: 'Idle', Modified: false },
  ]), new FakeArtifacts(), undefined, statFile);
  const { targets } = await adapter.discover({ includeTargets: true, includeCapabilities: false });
  const entry = (documentId: string) => targets.targets.find(value => value.target.kind === 'host_selector' && value.target.documentId === documentId)!;
  assert.deepEqual([entry(saved).modified, entry(saved).fileInfo], [true, { size: 2048, mtime: '2026-10-05T07:58:00.000Z' }]);
  // Only paths the host itself reported are statted; an unsaved document has neither path nor metadata.
  assert.deepEqual(statted, ['D:\\proj\\tower.3dm']);
  assert.equal(entry(unsaved).modified, false); assert.equal('fileInfo' in entry(unsaved), false);
});

test('older hosts omit the unsaved flag instead of reporting no unsaved changes', async () => {
  const documentId = randomUUID();
  const adapter = new RouterAdapter('device-one', router([{ DocumentId: documentId, DisplayName: 'old', SolverState: 'Idle' }]), new FakeArtifacts());
  const { targets } = await adapter.discover({ includeTargets: true, includeCapabilities: false });
  const entry = targets.targets.find(value => value.target.kind === 'host_selector' && value.target.documentId === documentId)!;
  assert.equal('modified' in entry, false);
});

test('missing or unreadable paths keep the document discoverable with a reason', async () => {
  for (const [code, reason] of [['ENOENT', 'not_found'], ['EACCES', 'access_denied'], ['EPERM', 'access_denied'], ['EIO', 'error']] as const)
    assert.deepEqual(await documentFileInfo('D:\\gone.3dm', async () => { throw errno(code); }), { unavailable: reason });
});

test('lineage fields reach only a Cloud that advertised acceptsDocumentLineage', () => {
  const documentId = randomUUID();
  const discovery = { targets: { deviceId: 'device-one', observedAt: null, completeness: 'complete', targets: [{ target: { kind: 'host_selector', deviceId: 'device-one', hostInstanceId: hostId, targetKind: 'Rhino', scope: 'RhinoDocument', documentId }, observation: { state: 'available', observedAt: null }, availability: 'Ready', displayName: 'tower.3dm', filePath: 'D:\\proj\\tower.3dm', modified: true, fileInfo: { unavailable: 'error' } }] }, capabilities: { deviceId: 'device-one', catalogHash: 'sha256:' + '0'.repeat(64), observedAt: null, completeness: 'unknown', routerStatus: 'Unknown', hostStatus: 'Unknown', operations: [], codeLanes: [], supportsHostContinuation: false } } as unknown as DiscoveryResult;
  for (const accepts of [false, true]) {
    const sent: { payload: DiscoveryResult }[] = [];
    const session = new DeviceSession({} as ConstructorParameters<typeof DeviceSession>[0], text => sent.push(JSON.parse(text)));
    Object.assign(session, { epoch: 'epoch', documentLineage: accepts });
    session.send('discovery.result', discovery);
    const entry = sent[0]!.payload.targets.targets[0]!;
    assert.deepEqual(['modified' in entry, 'fileInfo' in entry, entry.filePath], [accepts, accepts, 'D:\\proj\\tower.3dm']);
  }
});

test('a hung stat times out as unavailable instead of holding discovery', async () => {
  const started = Date.now();
  assert.deepEqual(await documentFileInfo('\\\\slow-share\\tower.3dm', () => new Promise(() => {}), 20), { unavailable: 'error' });
  assert.ok(Date.now() - started < 1000);
});

test('document metadata is collected concurrently', async () => {
  let active = 0, peak = 0;
  const statFile: FileStat = async () => { active++; peak = Math.max(peak, active); await new Promise(resolve => setTimeout(resolve, 20)); active--; return { size: 1, mtime: new Date(0) }; };
  const documents = [0, 1, 2].map(i => ({ DocumentId: randomUUID(), DisplayName: `d${i}`, SolverState: 'Idle', FilePath: `D:\\proj\\d${i}.3dm` }));
  const { targets } = await new RouterAdapter('device-one', router(documents), new FakeArtifacts(), undefined, statFile).discover({ includeTargets: true, includeCapabilities: false });
  assert.equal(peak, 3);
  assert.equal(targets.targets.filter(entry => entry.fileInfo).length, 3);
});
