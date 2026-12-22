// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync, writeFileSync, mkdtempSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { validateInstallerPayload } from './windows-installer-manifest.mjs';
import { rejectFaultInjectionBuild } from './windows-setup-build-guard.mjs';
import { validateUpdatePublicKey } from './windows-update-public-key.mjs';

const payload = resolve(process.argv[2]);
const output = resolve(process.argv[3]);
const releaseVersion = process.argv[4] ?? '0.0.0.0';
if (!/^\d{1,9}\.\d{1,9}\.\d{1,9}\.\d{1,9}$/.test(releaseVersion)) throw new Error('Invalid release version');
const root = resolve(import.meta.dirname, '..');
const publicKey = process.argv[5] ? resolve(process.argv[5]) : join(root, 'deploy/workbench/windows/update-public.pem');
validateUpdatePublicKey(readFileSync(publicKey, 'utf8'));
const entries = validateInstallerPayload(payload);
const pins = JSON.parse(readFileSync(join(root, 'deploy/workbench/windows/installer-runtimes.json'), 'utf8'));
const nodePath = 'lib/connector/runtime/node.exe';
const nodeBytes = readFileSync(join(payload, nodePath));
if (nodeBytes.length !== pins.node.size || createHash('sha256').update(nodeBytes).digest('hex') !== pins.node.hash)
  throw new Error('Payload Node must match the pinned official download');
if (entries.some(name => name.split('/').at(-1).toLowerCase() === 'node.exe' && name !== nodePath))
  throw new Error('Unexpected additional node.exe would be excluded by NSIS');
const deletes = [];
for (const name of entries) {
  deletes.push('Delete "$INSTDIR\\' + name.replaceAll('/', '\\') + '"');
}
for (const file of ['AiMo.Launcher.exe', 'net48/AiMo.Rhino.rhp', 'net8/AiMo.Rhino.rhp', 'lib/connector/runtime/node.exe']) {
  if (!existsSync(join(payload, file))) throw new Error('Missing payload: ' + file);
}
const staging = mkdtempSync(join(tmpdir(), 'aimo-installer-'));
const deleteList = join(staging, 'delete.nsh');
writeFileSync(deleteList, deletes.join('\n') + '\nDelete "$INSTDIR\\SHA256SUMS"\n');
execFileSync('dotnet', ['build', join(root, 'AiMo.Setup/AiMo.Setup.csproj'), '-c', 'Release', '-v', 'quiet'], { stdio: 'inherit' });
const helper = join(root, '.aimo-build/setup/net48');
for (const name of ['AiMo.Setup.exe', 'AiMo.Common.dll', 'Newtonsoft.Json.dll']) {
  const bytes = readFileSync(join(helper, name));
  rejectFaultInjectionBuild(bytes);
  if (bytes[0] !== 0x4d || bytes[1] !== 0x5a) throw new Error('Compiled Windows setup PE missing: ' + name);
}
execFileSync('makensis', ['-DPAYLOAD=' + payload, '-DOUTPUT=' + output, '-DDELETE_LIST=' + deleteList, '-DRELEASE_VERSION=' + releaseVersion,
  '-DSETUP_HELPER=' + helper,
  ...(publicKey ? ['-DUPDATE_PUBLIC_KEY=' + publicKey] : []),
  join(root, 'deploy/workbench/windows/AiMoOutput.nsi')], { stdio: 'inherit' });
console.log(createHash('sha256').update(readFileSync(output)).digest('hex'));
