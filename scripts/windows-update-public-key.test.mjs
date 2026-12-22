// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createHash } from 'node:crypto';
import { validateUpdatePublicKey } from './windows-update-public-key.mjs';

test('only public RSA trust is accepted and keyId is the SPKI fingerprint', () => {
  const {publicKey, privateKey} = generateKeyPairSync('rsa', {modulusLength:3072});
  const pem = publicKey.export({type:'spki',format:'pem'});
  assert.equal(validateUpdatePublicKey(pem), createHash('sha256').update(publicKey.export({type:'spki',format:'der'})).digest('hex'));
  assert.throws(() => validateUpdatePublicKey(privateKey.export({type:'pkcs8',format:'pem'})), /never private-key/);
  assert.throws(() => validateUpdatePublicKey(pem + pem), /exactly one/);
  assert.throws(() => validateUpdatePublicKey(pem + privateKey.export({type:'pkcs8',format:'pem'})), /exactly one/);
});

test('weak and non-RSA public keys are rejected', () => {
  for (const key of [generateKeyPairSync('rsa',{modulusLength:2048}).publicKey, generateKeyPairSync('ed25519').publicKey])
    assert.throws(() => validateUpdatePublicKey(key.export({type:'spki',format:'pem'})), /RSA >=3072/);
});
