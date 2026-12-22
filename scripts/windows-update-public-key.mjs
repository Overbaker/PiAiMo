// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createPublicKey, createHash } from 'node:crypto';

export function validateUpdatePublicKey(pem) {
  if (typeof pem !== 'string' || pem.length > 16384 || !/^-----BEGIN PUBLIC KEY-----\s+[A-Za-z0-9+/=\s]+-----END PUBLIC KEY-----\s*$/.test(pem))
    throw new Error('Update trust must contain exactly one SPKI PUBLIC KEY, never private-key material');
  const key = createPublicKey(pem);
  if (key.asymmetricKeyType !== 'rsa' || key.asymmetricKeyDetails.modulusLength < 3072)
    throw new Error('Update public key must be RSA >=3072 bits');
  return createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex');
}
