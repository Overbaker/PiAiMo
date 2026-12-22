// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateUpdatePublicKey } from './windows-update-public-key.mjs';

test('published public metadata matches the pinned SPKI and does not enable promotion', () => {
  const directory = new URL('../deploy/workbench/windows/', import.meta.url);
  const metadata = JSON.parse(readFileSync(new URL('update-signing-public.json', directory), 'utf8'));
  const pem = readFileSync(new URL('update-public.pem', directory), 'utf8');
  assert.equal(metadata.keyId, validateUpdatePublicKey(pem));
  assert.equal(metadata.algorithm, 'RSA-PSS-SHA256');
  assert.equal(metadata.bits, 4096);
  assert.equal(metadata.publicKeyFile, 'update-public.pem');
  assert.equal(metadata.automaticPromotion, false);
  assert.doesNotMatch(pem, /PRIVATE KEY/);
});

test('installer packaging defaults to the pinned public key and validates before NSIS', () => {
  const source = readFileSync(new URL('./package-windows-installer.mjs', import.meta.url), 'utf8');
  assert.match(source, /join\(root, 'deploy\/workbench\/windows\/update-public.pem'\)/);
  const validate = source.indexOf('validateUpdatePublicKey(readFileSync(publicKey');
  assert.ok(validate >= 0 && validate < source.indexOf("execFileSync('makensis'"));
});

test('managed signing checks promotion and committed source before creating output', () => {
  const source = readFileSync(new URL('./sign-windows-update.mjs', import.meta.url), 'utf8');
  const output = source.indexOf("writeFileSync(outputPrefix + '.json'");
  const policy = source.indexOf("channel === 'stable' && status.allowStable !== true");
  const committed = source.indexOf('head !== sourceCommit || changes');
  assert.ok(policy >= 0 && policy < output);
  assert.ok(committed >= 0 && committed < output);
  assert.match(source, /status.keyId !== keyId \|\| keyId !== pinnedId/);
});

test('stable signing needs an explicit, revocable operator promotion beside immutable key metadata', () => {
  const source = readFileSync(new URL('./provision-windows-signing-key.mjs', import.meta.url), 'utf8');
  assert.match(source, /metadata\.allowStable !== false/);
  assert.match(source, /'--authorize-stable', '--revoke-stable'/);
  assert.match(source, /record\.keyId !== state\.keyId/);
  assert.doesNotMatch(source, /allowStable: true/);
});
