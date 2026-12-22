// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import * as fs from 'node:fs';
import { join } from 'node:path';
import { generateKeyPairSync, createPrivateKey, createPublicKey, createHash, randomBytes, sign, verify, constants } from 'node:crypto';
const productConfig = JSON.parse(fs.readFileSync(new URL('../piaimo.config.json', import.meta.url), 'utf8'));

// Operator-only provisioning. The fixed store is deliberately outside both the
// checkout and the aimo-cloud-owned application data directory.
const root = '/var/lib/aimo-release-signing';
const keys = join(root, 'keys');
const active = join(root, 'active.json');
const lockPath = join(root, 'provision.lock');
let ownedLock;

function directory(path, mode, create = false) {
  if (!fs.existsSync(path) && create) fs.mkdirSync(path, { mode });
  const st = fs.lstatSync(path);
  if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== 0 || (st.mode & 0o777) !== mode)
    throw new Error('Protected directory ownership or permissions invalid');
}
function read(path, mode, limit) {
  const fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.uid !== 0 || st.nlink !== 1 || (st.mode & 0o777) !== mode || st.size > limit)
      throw new Error('Protected key file ownership, permissions or size invalid');
    return fs.readFileSync(fd);
  } finally { fs.closeSync(fd); }
}
function write(path, bytes, mode) {
  const fd = fs.openSync(path, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, mode);
  try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function flushDirectory(path) {
  const fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function fingerprint(publicKey) { return createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex'); }
function selfCheck(privateKey, publicKey, keyId) {
  const challenge = Buffer.from('AiMo release signing self-check/v1\n' + keyId + '\n' + randomBytes(32).toString('hex'));
  const signature = sign('sha256', challenge, { key: privateKey, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 });
  if (!verify('sha256', challenge, { key: publicKey, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 }, signature))
    throw new Error('Signing self-check failed');
}

try {
  const command = process.argv[2];
  if (process.platform !== 'linux' || process.getuid() !== 0 || process.argv.length !== 3 ||
      !['--initialize', '--status', '--export-public', '--authorize-stable', '--revoke-stable'].includes(command))
    throw new Error('Root-only usage: provision-windows-signing-key --initialize|--status|--export-public|--authorize-stable|--revoke-stable');
  for (const path of ['/var', '/var/lib']) directory(path, 0o755);
  const initialize = command === '--initialize';
  directory(root, 0o700, initialize); directory(keys, 0o700, initialize);
  if (initialize) {
    write(lockPath, JSON.stringify({ pid: process.pid, startedUtc: new Date().toISOString() }) + '\n', 0o600);
    ownedLock = fs.lstatSync(lockPath);
  }
  if (fs.readdirSync(root).some(name => name !== 'keys' && name !== 'active.json' && !(ownedLock && name === 'provision.lock')))
    throw new Error('Unrecognized or in-progress signing-store material; manual inspection required');
  let created = false;
  if (!fs.existsSync(active)) {
    if (!initialize || fs.readdirSync(keys).length !== 0) throw new Error('No active key or incomplete prior provisioning; refusing to generate a replacement');
    const pair = generateKeyPairSync('rsa', { modulusLength: 4096, publicExponent: 65537 });
    const keyId = fingerprint(pair.publicKey); selfCheck(pair.privateKey, pair.publicKey, keyId);
    const home = join(keys, keyId); directory(home, 0o700, true);
    write(join(home, 'private.pem'), pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), 0o600);
    write(join(home, 'public.pem'), pair.publicKey.export({ type: 'spki', format: 'pem' }), 0o644);
    write(join(home, 'metadata.json'), JSON.stringify({ schemaVersion: 'aimo.release-key/v1', keyId, algorithm: 'RSA-PSS-SHA256', bits: 4096,
      createdUtc: new Date().toISOString(), repository: productConfig.updateRepository, allowStable: false }, null, 2) + '\n', 0o600);
    flushDirectory(home); flushDirectory(keys);
    write(active + '.tmp', JSON.stringify({ schemaVersion: 'aimo.release-signing/v1', keyId }) + '\n', 0o600);
    // Exclusive publication: never replace another active record, even if an
    // external operator changes the store while this process owns its lock.
    fs.linkSync(active + '.tmp', active); fs.unlinkSync(active + '.tmp'); flushDirectory(root); created = true;
  }
  const state = JSON.parse(read(active, 0o600, 16384));
  if (state.schemaVersion !== 'aimo.release-signing/v1' || !/^[a-f0-9]{64}$/.test(state.keyId) || Object.keys(state).length !== 2)
    throw new Error('Unsupported active-key record');
  const names = fs.readdirSync(keys);
  if (names.length !== 1 || names[0] !== state.keyId) throw new Error('Unexpected key inventory; manual inspection required');
  const home = join(keys, state.keyId); directory(home, 0o700);
  const publicPem = read(join(home, 'public.pem'), 0o644, 16384).toString('utf8');
  const publicKey = createPublicKey(publicPem);
  const privateKey = createPrivateKey(read(join(home, 'private.pem'), 0o600, 32768));
  const metadata = JSON.parse(read(join(home, 'metadata.json'), 0o600, 16384));
  if (publicKey.asymmetricKeyType !== 'rsa' || privateKey.asymmetricKeyType !== 'rsa' || publicKey.asymmetricKeyDetails.modulusLength !== 4096 ||
      fingerprint(publicKey) !== state.keyId || fingerprint(createPublicKey(privateKey)) !== state.keyId || metadata.keyId !== state.keyId ||
      metadata.schemaVersion !== 'aimo.release-key/v1' || metadata.algorithm !== 'RSA-PSS-SHA256' || metadata.bits !== 4096 || metadata.allowStable !== false ||
      metadata.repository !== productConfig.updateRepository) throw new Error('Key identity or policy mismatch');
  selfCheck(privateKey, publicKey, state.keyId);
  // The provisioning metadata stays immutable (allowStable:false); stable signing is an
  // explicit operator promotion recorded beside it, and revoking it pauses the stable channel.
  const stablePath = join(home, 'stable-authorization.json');
  if (command === '--authorize-stable' && !fs.existsSync(stablePath)) {
    write(stablePath, JSON.stringify({ schemaVersion: 'aimo.release-stable/v1', keyId: state.keyId, authorizedUtc: new Date().toISOString() }) + '\n', 0o600);
    flushDirectory(home);
  }
  if (command === '--revoke-stable' && fs.existsSync(stablePath)) { fs.unlinkSync(stablePath); flushDirectory(home); }
  let allowStable = false;
  if (fs.existsSync(stablePath)) {
    const record = JSON.parse(read(stablePath, 0o600, 4096));
    if (record.schemaVersion !== 'aimo.release-stable/v1' || record.keyId !== state.keyId || Object.keys(record).length !== 3)
      throw new Error('Stable authorization record invalid');
    allowStable = true;
  }
  // Neither the private bytes nor signatures over release-shaped data are emitted.
  if (command === '--export-public') process.stdout.write(publicPem);
  else console.log(JSON.stringify({ created, keyId: state.keyId, algorithm: metadata.algorithm, bits: 4096, store: root,
    publicKeyPath: join(home, 'public.pem'), allowStable, selfCheck: 'passed' }));
} catch (error) {
  console.error('signing_store_failed: ' + (error instanceof Error ? error.message : 'operation failed'));
  process.exitCode = 1;
} finally {
  if (ownedLock) {
    try {
      const current = fs.lstatSync(lockPath);
      if (current.ino !== ownedLock.ino || current.dev !== ownedLock.dev || current.uid !== 0 || !current.isFile()) throw new Error('Provisioning lock changed');
      fs.unlinkSync(lockPath); flushDirectory(root);
    } catch { console.error('signing_store_failed: provisioning lock requires manual inspection'); process.exitCode = 1; }
  }
}
