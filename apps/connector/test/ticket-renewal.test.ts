// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Artifact } from '@aimo/contracts/executor';
import { CloudArtifacts, contentHash } from '../src/artifacts.js';
import { harness, submit } from './helpers.js';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const failure = (code: string, status = 401) => json({ code, category: 'auth', message: 'Ticket fixture rejection.', retryPolicy: 'never', traceId: 'test-ticket' }, status);

for (const mode of ['expired-on-arrival', 'expired-at-transfer', 'revoked-on-renewal', 'changed-content', 'always-expired', 'unrelated-auth-error'] as const) test(`H6 expired download ticket: ${mode}`, async () => {
  const h = harness();
  try {
    const input = await submit(); const bytes = Buffer.from('immutable archive bytes');
    const ref = { artifactId: 'original-artifact', version: 2 };
    const metadata: Artifact = { ...ref, projectId: input.projectId, name: 'original.gh', origin: 'uploaded', mediaType: 'application/octet-stream', kind: 'file', size: bytes.length, contentHash: contentHash(bytes), availability: 'available', previewRefs: [], parentRefs: [], uploadedBy: 'test-user', createdAt: new Date().toISOString() };
    let tickets = 0; let transfers = 0;
    const fetcher: typeof fetch = async (url, options) => {
      if (String(url).includes('/download-ticket')) {
        tickets++;
        assert.deepEqual(JSON.parse(String(options?.body)), { version: ref.version, purpose: 'execution_input' });
        if (tickets === 2 && mode === 'revoked-on-renewal') return failure('device_unauthorized');
        return json({ artifactRef: ref, downloadUrl: '/api/v1/artifact-content/ticket-' + tickets, expiresAt: new Date(Date.now() + (mode === 'always-expired' || mode === 'expired-on-arrival' && tickets === 1 ? -60_000 : 60_000)).toISOString(), contentHash: tickets === 2 && mode === 'changed-content' ? contentHash('changed bytes') : metadata.contentHash, size: bytes.length });
      }
      if (String(url).includes('/artifact-content/')) {
        transfers++;
        assert.equal(new Headers(options?.headers).has('Authorization'), false);
        if (transfers === 1 && mode !== 'expired-on-arrival') return failure(mode === 'unrelated-auth-error' ? 'artifact_forbidden' : 'download_ticket_expired');
        return new Response(new Uint8Array(bytes));
      }
      return json(metadata);
    };
    const artifacts = new CloudArtifacts('https://cloud.test', 'test-device-credential', join(h.directory, 'workspace'), h.journal, 1024, fetcher);
    if (mode === 'expired-on-arrival' || mode === 'expired-at-transfer') {
      const result = await artifacts.download(ref, input, randomUUID());
      assert.deepEqual(result.bytes, bytes); assert.deepEqual(readFileSync(result.path), bytes);
      assert.equal(tickets, 2); assert.equal(transfers, mode === 'expired-on-arrival' ? 1 : 2);
    } else {
      await assert.rejects(artifacts.download(ref, input, randomUUID()), error => {
        const code = (error as { code?: string }).code;
        assert.equal(code, mode === 'revoked-on-renewal' ? 'device_unauthorized' : mode === 'changed-content' ? 'artifact_ticket_invalid' : mode === 'always-expired' ? 'artifact_ticket_expired' : 'artifact_download_failed');
        return true;
      });
      assert.equal(tickets, mode === 'unrelated-auth-error' ? 1 : 2);
      assert.equal(transfers, mode === 'always-expired' ? 0 : 1);
    }
    assert.equal(h.adapter.dispatched.length, 0);
  } finally { h.close(); }
});
