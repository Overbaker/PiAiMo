// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ConnectorCredentials, ConnectorLoginStart, ConnectorLoginTicket, ConnectorLoginExchange, DeviceAuthorizationDecision, DeviceAuthorizationView } from '@aimo/contracts';
import { assertContract } from '@aimo/contracts';
import { Auth, secret, type Actor } from './auth.js';
import { DeviceGateway } from './gateway.js';
import { Store, fail, id } from './store.js';
import { sha256, secretMatches } from './google-login.js';

interface DeviceLoginRecord { requestId: string; request: ConnectorLoginStart; expiresAt: string; status: DeviceAuthorizationView['status']; principalId?: string; codeHash?: string; deviceId?: string; ownershipModel?: 'account'; }
export class DeviceLogin {
  constructor(readonly store: Store, readonly auth: Auth, readonly devices: DeviceGateway, readonly publicUrl: string) {}
  start(request: ConnectorLoginStart): ConnectorLoginTicket {
    assertContract('ConnectorLoginStart', request);
    const redirect = new URL(request.redirectUri);
    if (redirect.protocol !== 'http:' || redirect.hostname !== '127.0.0.1' || !redirect.port || Number(redirect.port) < 1024 || redirect.pathname !== '/aimo/callback' || redirect.search || redirect.hash || redirect.username || redirect.password || redirect.href !== request.redirectUri) fail(400, 'device_callback_invalid', 'validation', 'Device callback must use the supported loopback address.');
    return this.store.transaction(() => {
      for (const record of this.store.all<DeviceLoginRecord>('device_login')) if (Date.parse(record.expiresAt) <= Date.now()) this.store.delete('device_login', record.requestId);
      if (this.store.all('device_login').length >= 1000) fail(429, 'device_login_capacity', 'busy', 'Too many device authorizations. Try later.');
      this.store.admit();
      const requestId = id(); const expiresAt = new Date(Date.now() + 600_000).toISOString();
      this.store.put('device_login', requestId, { requestId, request, expiresAt, status: 'pending' } satisfies DeviceLoginRecord);
      return { requestId, expiresAt, authorizationUrl: this.publicUrl + '/connect?request=' + requestId };
    });
  }
  private current(requestId: string): DeviceLoginRecord {
    const record = this.store.get<DeviceLoginRecord>('device_login', requestId);
    if (!record || Date.parse(record.expiresAt) <= Date.now()) fail(410, 'device_login_expired', 'auth', 'Device authorization has expired. Start login again on the device.');
    return record;
  }
  view(actor: Actor, requestId: string): DeviceAuthorizationView {
    this.auth.session(actor); const record = this.current(requestId);
    if (record.principalId && actor.kind === 'user' && record.principalId !== actor.principalId) fail(403, 'device_login_forbidden', 'auth', 'Device authorization belongs to a different account.');
    return { requestId, displayName: record.request.displayName, connectorVersion: record.request.connectorVersion, expiresAt: record.expiresAt, status: record.status };
  }
  decide(actor: Actor, requestId: string, decision: DeviceAuthorizationDecision): { authorizationUrl: string } {
    assertContract('DeviceAuthorizationDecision', decision); this.auth.session(actor);
    if (actor.kind !== 'user') fail(403, 'user_required', 'auth', 'Sign in to authorize this device.');
    return this.store.transaction(() => {
      const record = this.current(requestId);
      if (record.status !== 'pending') fail(409, 'device_login_decided', 'conflict', 'Device authorization has already been decided.');
      const redirect = new URL(record.request.redirectUri); redirect.searchParams.set('state', record.request.state);
      record.principalId = actor.principalId;
      if (decision.decision === 'approve') {
        this.auth.principal(actor.principalId);
        const code = secret(); record.codeHash = sha256(code); record.status = 'approved'; record.ownershipModel = 'account';
        record.expiresAt = new Date(Math.min(Date.parse(record.expiresAt), Date.now() + 120_000)).toISOString();
        redirect.searchParams.set('code', code);
      } else { record.status = 'denied'; redirect.searchParams.set('error', 'access_denied'); }
      this.store.admit(); this.store.put('device_login', requestId, record);
      return { authorizationUrl: redirect.href };
    });
  }
  exchange(request: ConnectorLoginExchange): ConnectorCredentials {
    assertContract('ConnectorLoginExchange', request);
    return this.store.transaction(() => {
      const record = this.current(request.requestId);
      if (record.status !== 'approved' || !record.codeHash || !secretMatches(request.code, record.codeHash) || sha256(request.codeVerifier) !== record.request.codeChallenge) fail(401, 'device_login_invalid', 'auth', 'Device authorization cannot be redeemed.');
      if (record.ownershipModel !== 'account') fail(409, 'device_login_upgrade_required', 'version', 'Start device authorization again to confirm account ownership.');
      const principal = this.auth.principal(record.principalId!);
      // Both legacy pairing and automatic login use exactly the same device issuer.
      // The private legacy ticket stays in this transaction, never in browser output.
      const ticket = this.devices.pairing(principal.principalId, record.request.displayName);
      const credentials = this.devices.pair({ pairingId: ticket.pairingId, pairingCode: ticket.pairingCode, deviceIdentity: record.request.deviceIdentity, connectorInstanceId: record.request.connectorInstanceId, connectorVersion: record.request.connectorVersion });
      this.store.delete('pairing', ticket.pairingId);
      record.status = 'consumed'; record.deviceId = credentials.deviceId; delete record.codeHash; this.store.put('device_login', record.requestId, record);
      return credentials;
    });
  }
}
