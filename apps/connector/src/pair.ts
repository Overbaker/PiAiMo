// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { assertContract, assertResponse, parseJson } from '@aimo/contracts/executor';
import type { ConnectorCredentials, ConnectorPairRequest } from '@aimo/contracts/executor';
import { boundedBody } from './artifacts.js';
import { ConnectorFailure } from './errors.js';
import { secureUrl } from './security.js';

export async function pairDevice(options: {
  cloudUrl: string; pairingId: string; pairingCode: string; signal?: AbortSignal; request?: typeof fetch;
}): Promise<ConnectorCredentials> {
  const cloud = secureUrl(options.cloudUrl).origin;
  const body = assertContract<ConnectorPairRequest>('ConnectorPairRequest', { pairingId: options.pairingId,
    pairingCode: options.pairingCode, deviceIdentity: randomUUID(), connectorInstanceId: randomUUID(), connectorVersion: '0.1.0' });
  try {
    const signal = AbortSignal.any([AbortSignal.timeout(30_000), ...(options.signal ? [options.signal] : [])]);
    const response = await (options.request ?? fetch)(new URL('/connector/v1/pair', cloud), { method: 'POST', redirect: 'error', signal,
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!response.ok) throw new ConnectorFailure('pairing_rejected', 'Cloud rejected this pairing code or it has expired.', 'auth');
    return assertResponse<ConnectorCredentials>('ConnectorCredentials', parseJson((await boundedBody(response, 32_768)).toString('utf8')));
  } catch (error) {
    if (error instanceof ConnectorFailure) throw error;
    throw new ConnectorFailure(options.signal?.aborted ? 'login_cancelled' : 'pairing_rejected', 'Manual device pairing did not complete.', 'auth');
  }
}
