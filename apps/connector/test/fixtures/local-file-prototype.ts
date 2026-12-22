import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { LocalFileTransferService } from '../../src/local-files.js';
import { privateDirectory, privateWrite } from '../../src/security.js';
import { assertContract, parseJson, type LocalTransferGrant } from '@aimo/contracts/executor';

/** Isolated browser acceptance fixture: no product credentials, Router, host operations, or installed-product mutations. */
async function main(): Promise<void> {
  const directory = privateDirectory(resolve(process.argv[2]!));
  const installed = assertContract<LocalTransferGrant>('LocalTransferGrant', parseJson(readFileSync(join(directory, 'grant.json'), 'utf8')));
  const instance = randomUUID(); const grant = { ...installed, connectorInstanceId: instance, expiresAt: new Date(Date.now() + 600_000 - 1000).toISOString() };
  let registrations = 0; let receivedBytes = 0; let priorControl = '';
  const service = new LocalFileTransferService({ directory: join(directory, 'workspace'), deviceId: grant.deviceId, connectorInstanceId: instance, origin: grant.origin, enabled: true,
    register: async (transferId, fileRef) => { registrations++; receivedBytes = fileRef.size; privateWrite(join(directory, 'registered.json'), JSON.stringify({ transferId, fileRef, registrations, receivedBytes, originalCloudBytes: 0 })); return fileRef; } });
  await service.start(); service.setConnected(true); service.installGrant(grant);
  privateWrite(join(directory, 'ready.json'), JSON.stringify({ descriptor: service.descriptor(), transferId: grant.transferId, expiresAt: grant.expiresAt, pid: process.pid, nodeVersion: process.version }));
  const timer = setInterval(() => {
    try {
      const file = join(directory, 'control.json'); if (!existsSync(file)) return;
      const control = parseJson<{ id: string; action: string }>(readFileSync(file, 'utf8'), { maxBytes: 4096 }); if (control.id === priorControl) return;
      priorControl = control.id;
      if (control.action === 'authorize') service.authorize(grant.transferId);
      else if (control.action === 'revoke') service.revoke(grant.transferId);
      else if (control.action === 'shutdown') { clearInterval(timer); void service.close().finally(() => process.exit(0)); }
      else throw new Error('unsupported fixture command');
      writeFileSync(join(directory, 'controlled.json'), JSON.stringify({ id: control.id, action: control.action }));
    } catch { privateWrite(join(directory, 'fixture-error.json'), JSON.stringify({ code: 'fixture_control_failed' })); }
  }, 100);
  const stop = () => { clearInterval(timer); void service.close().finally(() => process.exit(0)); };
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
}
void main().catch(() => { process.stderr.write('local_file_prototype_failed\n'); process.exitCode = 1; });
