// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash, createPrivateKey, createPublicKey, sign, constants } from 'node:crypto';
import { rejectFaultInjectionBuild } from './windows-setup-build-guard.mjs';
import { validateUpdatePublicKey } from './windows-update-public-key.mjs';
import { resolve, join } from 'node:path';
import { execFileSync } from 'node:child_process';
const productConfig = JSON.parse(readFileSync(new URL('../piaimo.config.json', import.meta.url), 'utf8'));

const [installer, keyPath, version, tag, sourceCommit, outputPrefix, channel, minimumVersion] = process.argv.slice(2);
if (!installer || !keyPath || !outputPrefix || !/^\d{1,9}\.\d{1,9}\.\d{1,9}\.\d{1,9}$/.test(version ?? '')
    || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(tag ?? '') || !/^[a-f0-9]{40}$/.test(sourceCommit ?? '')
    || !['stable', 'prerelease'].includes(channel) || !/^\d{1,9}\.\d{1,9}\.\d{1,9}\.\d{1,9}$/.test(minimumVersion ?? ''))
    throw new Error('Usage: sign-windows-update INSTALLER PRIVATE_KEY VERSION TAG SOURCE_COMMIT OUTPUT_PREFIX CHANNEL MINIMUM_VERSION');
const bytes = readFileSync(installer);
rejectFaultInjectionBuild(bytes);
const key = createPrivateKey(readFileSync(keyPath));
if (key.asymmetricKeyType !== 'rsa' || key.asymmetricKeyDetails.modulusLength < 3072) throw new Error('RSA key >=3072 bits required');
if (bytes.length > 300 * 1024 * 1024 || bytes.length === 0) throw new Error('Invalid installer size');
const keyId = createHash('sha256').update(createPublicKey(key).export({ type:'spki', format:'der' })).digest('hex');
const root = resolve(import.meta.dirname, '..');
const pinnedId = validateUpdatePublicKey(readFileSync(join(root, 'deploy/workbench/windows/update-public.pem'), 'utf8'));
if (keyId === pinnedId || resolve(keyPath).startsWith('/var/lib/aimo-release-signing/')) {
  const status = JSON.parse(execFileSync(process.execPath, [join(root, 'scripts/provision-windows-signing-key.mjs'), '--status'], { encoding:'utf8' }));
  if (status.keyId !== keyId || keyId !== pinnedId) throw new Error('Managed signing key and repository public pin differ');
  if (resolve(keyPath) !== join('/var/lib/aimo-release-signing/keys', keyId, 'private.pem')) throw new Error('Managed key must be used only from its protected custody path');
  if (channel === 'stable' && status.allowStable !== true) throw new Error('Stable signing is not authorized; use prerelease until acceptance and promotion approval');
  const head = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding:'utf8' }).trim();
  const changes = execFileSync('git', ['-C', root, 'status', '--porcelain'], { encoding:'utf8' }).trim();
  if (head !== sourceCommit || changes) throw new Error('Managed signing requires a clean checkout at the declared source commit');
}
const data = Buffer.from(JSON.stringify({ schemaVersion:'aimo.update/v2', version, tag, sha256:createHash('sha256').update(bytes).digest('hex'),
  size:bytes.length, url:`${productConfig.updateRepository}/releases/download/${tag}/AiMoOutput-Setup.exe`,
  sourceCommit, updateType:'cold', protocolVersion:'aimo/v1', channel, keyId, platform:'win-x64', minimumVersion,
  transactionSchema:'aimo.setup-transaction/v1' }) + '\n');
writeFileSync(outputPrefix + '.json',data,{flag:'wx'});
writeFileSync(outputPrefix + '.sig',sign('sha256',data,{key,padding:constants.RSA_PKCS1_PSS_PADDING,saltLength:32}),{flag:'wx'});
console.log('Signed update manifest created. Private key was not copied.');
