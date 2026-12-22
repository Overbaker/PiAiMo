import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { Server } from 'node:net';
import { join } from 'node:path';
import type { ConnectorCredentials } from '@aimo/contracts/executor';
import { ConnectorChannel } from '../../src/channel.js';
import { ConnectorEngine } from '../../src/engine.js';
import { Journal } from '../../src/journal.js';
import { FakeAdapter } from '../helpers.js';
import { within } from '../round2-support.js';

interface Configuration {
  directory: string;
  origin: string;
  credentials: ConnectorCredentials;
  connectorInstanceId: string;
  executionId: string;
}
const config = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as Configuration;
assert.ok(process.env.NODE_EXTRA_CA_CERTS, 'The child must load its test CA at Node startup');
assert.equal(process.env.NODE_TLS_REJECT_UNAUTHORIZED, '1');

/** Router behavior alone is simulated. The channel, engine and journal are production code. */
class WssFakeAdapter extends FakeAdapter {
  override async discover() {
    const result = await super.discover();
    result.targets.deviceId = config.credentials.deviceId;
    result.capabilities.deviceId = config.credentials.deviceId;
    return result;
  }
}

const journal = new Journal(join(config.directory, 'connector.sqlite'), config.credentials.deviceId, true);
const adapter = new WssFakeAdapter();
const engine = new ConnectorEngine(config.credentials.deviceId, journal, adapter);
const diagnostics: string[] = [];
const channel = new ConnectorChannel({ credentials: config.credentials, cloudUrl: config.origin, connectorInstanceId: config.connectorInstanceId, engine, onDiagnostic: code => diagnostics.push(code) });
const originalListen = Object.getOwnPropertyDescriptor(Server.prototype, 'listen')!;
let listenCalls = 0;
let tlsAuthorized = false;
let running: Promise<void> | undefined;
let failureCode: string | undefined;
const stopMessage = new Promise<void>(resolve => {
  process.on('message', message => { if (message && typeof message === 'object' && 'kind' in message && message.kind === 'stop') resolve(); });
});

try {
  Object.defineProperty(Server.prototype, 'listen', { ...originalListen, value: function () {
    listenCalls++;
    throw new Error('The outbound Connector must not create a local listening server');
  } });
  running = channel.run();
  void running.catch(() => undefined);
  assert.ok(channel.socket, 'The production channel must create its outbound socket');
  channel.socket.on('open', () => {
    const socket = channel.socket as unknown as { _socket: { authorized: boolean; getProtocol(): string | null } };
    tlsAuthorized = socket._socket.authorized === true;
    process.send?.({ kind: 'tls-open', authorized: tlsAuthorized, protocol: socket._socket.getProtocol() });
  });
  await within(Promise.race([stopMessage, running.then(() => { throw new Error('Channel stopped before the parent completed its dispatch'); })]), 12_000);
  await within((async () => {
    while (true) {
      const row = journal.get(config.executionId);
      if (row?.result && row.acknowledgedRevision === row.snapshot.revision) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  })(), 3000);
  assert.equal(tlsAuthorized, true);
  assert.equal(adapter.dispatched.length, 1);
  assert.equal(listenCalls, 0);
  channel.stop(); await within(running, 3000); await engine.drain();
} catch (error) {
  failureCode = error && typeof error === 'object' && 'code' in error ? String(error.code) : error instanceof Error ? error.name : 'worker_failure';
  process.exitCode = 1;
} finally {
  channel.stop();
  if (channel.socket) channel.socket.terminate();
  if (running) await within(running.catch(() => undefined), 3000).catch(() => undefined);
  const row = journal.get(config.executionId);
  writeFileSync(join(config.directory, 'worker-result.json'), JSON.stringify({
    ...(failureCode ? { failureCode } : {}), tlsAuthorized, listenCalls,
    dispatches: adapter.dispatched.length, queried: adapter.queried.length, diagnostics,
    unsettled: journal.unsettled().length, acknowledgedRevision: row?.acknowledgedRevision ?? null,
    snapshot: row?.snapshot ?? null, result: row?.result ?? null,
  }), { mode: 0o600 });
  Object.defineProperty(Server.prototype, 'listen', originalListen);
  journal.close(); process.disconnect?.();
}
