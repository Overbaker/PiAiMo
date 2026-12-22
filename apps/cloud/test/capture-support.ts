// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { assertContract, type CapturePush, type ViewCaptureRecord } from '@aimo/contracts';
import { AiMoSessionService } from '../src/sessions.js';
import { credentialHash } from '../src/auth.js';
import { id } from '../src/store.js';
import { CanvasTaskAreas } from '../src/canvas/task-areas.js';
import { CaptureInbox } from '../src/capture-inbox.js';

export function captureFixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'capture-inbox-'));
  const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://localhost', accounts: [{ principalId: 'owner', accountName: 'owner', displayName: 'Owner', credentialHash: credentialHash('fixture') }], piFactory: { history: () => [], open: async () => { throw Error('No real model'); } } });
  const login = service.auth.login('owner', 'fixture'), actor = service.auth.authenticate('aimo_session=' + login.sessionId, undefined);
  if (actor.kind !== 'user') throw Error('user');
  const project = service.createProject(actor, 'Captures');
  const pairing = service.devices.pairing('owner', 'Studio');
  const paired = service.devices.pair({ pairingId: pairing.pairingId, pairingCode: pairing.pairingCode, deviceIdentity: 'studio', connectorInstanceId: id(), connectorVersion: 'test' });
  const areas = new CanvasTaskAreas(service);
  const createArea = (projectId = project.projectId) => {
    const project = service.project(actor, projectId), board = service.board(actor, project.defaultBoardId);
    return areas.create(actor, projectId, { clientRequestId: id(), boardId: board.boardId, expectedBoardRevision: board.revision, title: 'Area' });
  };
  const area = createArea(), inbox = new CaptureInbox(service, areas);
  const record = JSON.parse(readFileSync(new URL('../../../packages/contracts/fixtures/view-capture/v2-no-image.json', import.meta.url), 'utf8')) as ViewCaptureRecord;
  record.document.deviceId = paired.deviceId;
  const push = (): CapturePush => { const captureId = id(); return assertContract<CapturePush>('CapturePush', { captureId, record: { ...record, captureId } }); };
  t.after(async () => { await service.close(); rmSync(directory, { recursive: true, force: true }); });
  return { service, actor, project, area, createArea, inbox, areas, record, push, credentials: paired, deviceId: paired.deviceId };
}
