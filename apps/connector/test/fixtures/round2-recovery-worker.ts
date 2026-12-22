import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Journal } from '../../src/journal.js';
import { CloudArtifacts } from '../../src/artifacts.js';
import { RouterAdapter } from '../../src/router.js';
import { RouterClient } from '../../src/generated/router-client.js';
import { ConnectorEngine } from '../../src/engine.js';
import { DeviceSession } from '../../src/channel.js';
import type { ExecutionSubmit } from '@aimo/contracts/executor';

const config = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as { directory: string; pipePath: string; input: ExecutionSubmit };
const journal = new Journal(join(config.directory, 'journal.sqlite'), 'round2-identity');
const artifacts = new CloudArtifacts('https://artifact.fixture', 'fixture-device-credential', join(config.directory, 'workspace'), journal, 64 * 1024 * 1024, async () => {
  const row = journal.get(config.input.executionId)!;
  process.send?.({ checkpoint: 'raw-durable', rawPresent: !!row.raw, framePresent: !!row.rawFrame });
  return new Promise<Response>(() => undefined);
});
const engine = new ConnectorEngine('device-one', journal, new RouterAdapter('device-one', new RouterClient(undefined, config.pipePath), artifacts));
const session = new DeviceSession({ credentials: { deviceId: 'device-one', deviceCredential: 'fixture-device-credential', protocolVersion: 'aimo/v1', channelUrl: 'wss://artifact.fixture/connector/v1/channel' }, cloudUrl: 'https://artifact.fixture', connectorInstanceId: randomUUID(), engine }, () => undefined);
session.welcome({ schemaVersion: 'aimo/handshake/v1', kind: 'welcome', deviceId: 'device-one', protocolVersion: 'aimo/v1', connectionEpoch: 'disconnected-epoch', heartbeatIntervalMs: 1000, maxMessageBytes: 4 * 1024 * 1024, serverTime: new Date().toISOString() });
process.on('message', () => undefined); // Keep the fixture process alive at its deliberate crash checkpoint.
await engine.submit(config.input);
session.close();
process.send?.({ checkpoint: 'cloud-disconnected' });
await engine.drain();
