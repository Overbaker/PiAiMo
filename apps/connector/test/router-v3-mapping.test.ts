// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 4.3 / H5-wire-parity / H5-error-frame / H5-cancel-outcomes: the Connector wraps the existing TS
// RouterClient with a fixed v3 mapping. Checked here on the built packaging entry (what
// scripts/package-windows-workbench.mjs ships as app/apps/connector/dist) and over a real socket.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ConnectorEngine } from '../src/engine.js';
import { RouterAdapter } from '../src/router.js';
import * as generated from '../src/generated/router-client.js';
import { routerSourceHash } from '../src/generated/provenance.js';
import { LocalRouterFixture, selector, within } from './round2-support.js';
import { FakeArtifacts, harness, submit } from './helpers.js';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const canonical = join(root, 'skills/aimo/scripts/aimo-router-client.ts');
const mirror = join(root, 'clients/ts/aimo-router-client.ts');

/** The request builders exercised identically through each copy of the client. */
function frames(client: typeof generated) {
  const options = { hostInstanceId: selector.hostInstanceId, targetKind: 'Rhino', scope: 'RhinoDocument', documentId: selector.documentId, agentId: 'agent.fixed', conversationId: 'conversation.fixed', timeoutSeconds: 60 };
  const strip = (value: Record<string, unknown>) => { const copy = structuredClone(value); delete copy.runId; delete copy.requestId; delete copy.deadlineUtc; return copy; };
  return {
    operation: strip(client.operationRun('fixture_step', '1.0.0', { ...options, parameters: { Value: 1, 名称: '原文' }, expectedGeneration: 3 })),
    code: strip(client.codeRun('return 1;', options)),
    sequence: strip(client.sequenceRequest(selector.hostInstanceId, [client.sequenceStep('Operation', { operation: 'fixture_step', operationVersion: '1.0.0', parameters: {} })], { ...options, onFailure: 'Abort' })),
    compose: strip(client.composeRequest('ComponentScaffold', selector.hostInstanceId, { displayLabel: 'Fixture', summary: 'Fixture' }, options)),
  };
}

test('4.3 packaged Connector carries the byte-identical canonical Router client', async () => {
  const source = readFileSync(canonical, 'utf8');
  assert.equal(readFileSync(mirror, 'utf8'), source, 'clients/ts and the skill bundle copy are one source.');
  assert.equal(createHash('sha256').update(source).digest('hex'), routerSourceHash);
  // Build the packaging entry exactly as the release does (tsc of apps/connector), into a private output.
  const out = join(root, '.aimo-build', 'connector-packaging-entry');
  rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
  execFileSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '-p', join(root, 'apps/connector/tsconfig.json'), '--outDir', out], { stdio: 'pipe' });
  try {
    for (const entry of ['main.js', 'router.js', 'generated/router-client.js', 'generated/provenance.js']) assert.ok(existsSync(join(out, entry)), entry + ' is part of the packaged entry');
    const packagedProvenance = await import(pathToFileURL(join(out, 'generated/provenance.js')).href) as { routerSourceHash: string };
    assert.equal(packagedProvenance.routerSourceHash, routerSourceHash);
    assert.match(readFileSync(join(out, 'router.js'), 'utf8'), /from '\.\/generated\/router-client\.js'/, 'The packaged adapter wraps the generated reference client, not another implementation.');
    const packaged = await import(pathToFileURL(join(out, 'generated/router-client.js')).href) as typeof generated;
    const reference = await import(pathToFileURL(canonical).href) as typeof generated;
    assert.equal(packaged.VERSION, 3); assert.equal(packaged.MAX_FRAME_BYTES, reference.MAX_FRAME_BYTES);
    assert.deepEqual(frames(packaged), frames(reference), 'Packaged and canonical builders produce identical v3 requests.');
    assert.deepEqual(frames(generated), frames(reference));
    assert.equal(packaged.pipePath('designer'), reference.pipePath('designer'));
  } finally { rmSync(out, { recursive: true, force: true }); }
});

test('4.3 Error frames, PascalCase fields and cancel codes convert exactly', async () => {
  // PascalCase replies are converted only at the adapter boundary.
  assert.equal(generated.field({ RunId: 'r', StartedUtc: 's' }, 'runId'), 'r');
  assert.equal(generated.field({ runId: 'camel' }, 'runId'), 'camel');
  const wire = await new LocalRouterFixture().start();
  try {
    const client = new generated.RouterClient(undefined, wire.path);
    // An Error frame becomes a RouterError carrying the stable code and the original response frame.
    const missing = await client.getRun('00000000-0000-4000-8000-000000000001').then(() => null, error => error as InstanceType<typeof generated.RouterError>);
    assert.ok(missing instanceof generated.RouterError); assert.equal(missing.code, 'RunNotFound');
    assert.equal(generated.field(missing.response, 'code'), 'RunNotFound'); assert.equal(generated.field(missing.response, 'kind'), 'Error');
    // Each Router cancel code maps to one public disposition; only a real ACK is `acknowledged`.
    const expected: Record<string, { disposition?: string; cancelState?: string; rejects?: RegExp }> = {
      CancelAccepted: { disposition: 'accepted', cancelState: 'acknowledged' },
      RunAlreadyTerminal: { disposition: 'already_terminal', cancelState: 'acknowledged' },
      RunNotFound: { disposition: 'not_found', cancelState: 'requested' },
      RouterStopping: { rejects: /cancel_unconfirmed|Router confirmation is unavailable/ },
    };
    for (const [code, outcome] of Object.entries(expected)) {
      wire.cancelCode = code;
      const h = harness();
      try {
        const engine = new ConnectorEngine('device-one', h.journal, new RouterAdapter('device-one', client, new FakeArtifacts()));
        const input = await submit({ target: selector, operationOrCode: { kind: 'operation', name: 'fixture_write', version: '1.0.0', parameters: {} } });
        const row = h.journal.reserve(input).row;
        h.journal.beginDispatch(input.executionId, { verb: 'Execute', request: { runId: row.snapshot.routerRunId } }, Date.now());
        if (outcome.rejects) { await assert.rejects(within(engine.cancel(input.executionId)), outcome.rejects); continue; }
        const ack = await within(engine.cancel(input.executionId));
        assert.equal(ack.disposition, outcome.disposition, code); assert.equal(ack.cancelState, outcome.cancelState, code);
        assert.equal(h.journal.get(input.executionId)!.snapshot.outcome, 'unknown', code + ' never invents a host terminal');
      } finally { h.close(); }
    }
  } finally { await wire.close(); }
});
