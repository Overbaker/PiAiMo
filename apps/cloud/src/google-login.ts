// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { OAuth2Client, CodeChallengeMethod } from 'google-auth-library';
import { parseJson } from '@aimo/contracts';
import { Auth, secret, type GoogleIdentity } from './auth.js';
import { CloudError, Store, fail } from './store.js';

export interface GoogleConfiguration { clientId: string; clientSecret: string; }
export interface GoogleProvider {
  authorizationUrl(state: string, nonce: string, challenge: string): string;
  exchange(code: string, verifier: string, nonce: string): Promise<GoogleIdentity>;
}
export function readGoogleConfiguration(path: string | undefined): GoogleConfiguration | undefined {
  if (!path) return undefined;
  try {
    const value = parseJson<Record<string, unknown>>(readFileSync(path, 'utf8'), { maxBytes: 16384 });
    const web = value.web as Record<string, unknown> | undefined;
    const clientId = web?.client_id ?? value.clientId; const clientSecret = web?.client_secret ?? value.clientSecret;
    if (typeof clientId !== 'string' || !clientId.endsWith('.apps.googleusercontent.com') || typeof clientSecret !== 'string' || !clientSecret.trim()) throw new Error();
    return { clientId, clientSecret };
  } catch { throw new Error('google_configuration_invalid'); }
}
export const sha256 = (value: string): string => createHash('sha256').update(value).digest('base64url');
export function secretMatches(value: string, hash: string): boolean {
  const actual = Buffer.from(sha256(value)); const expected = Buffer.from(hash);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
export class GoogleOidc implements GoogleProvider {
  private readonly client: OAuth2Client;
  constructor(configuration: GoogleConfiguration, readonly redirectUri: string, client?: OAuth2Client) {
    this.client = client ?? new OAuth2Client({ clientId: configuration.clientId, clientSecret: configuration.clientSecret, redirectUri, transporterOptions: { timeout: 15_000, retry: false } });
    this.clientId = configuration.clientId;
  }
  private readonly clientId: string;
  authorizationUrl(state: string, nonce: string, challenge: string): string {
    return this.client.generateAuthUrl({ scope: ['openid', 'email'], response_type: 'code', access_type: 'online', state, nonce, code_challenge: challenge, code_challenge_method: CodeChallengeMethod.S256, prompt: 'select_account' });
  }
  async exchange(code: string, verifier: string, nonce: string): Promise<GoogleIdentity> {
    try {
      const { tokens } = await this.client.getToken({ code, codeVerifier: verifier, redirect_uri: this.redirectUri });
      if (!tokens.id_token) throw new Error();
      const ticket = await this.client.verifyIdToken({ idToken: tokens.id_token, audience: this.clientId });
      const payload = ticket.getPayload();
      const claims = payload as typeof payload & { nonce?: string };
      if (!claims || !['https://accounts.google.com', 'accounts.google.com'].includes(claims.iss) || claims.aud !== this.clientId || typeof claims.exp !== 'number' || !Number.isFinite(claims.exp) || claims.exp <= Date.now() / 1000 || claims.nonce !== nonce || typeof claims.sub !== 'string' || !claims.sub || typeof claims.email !== 'string' || !claims.email || claims.email_verified !== true || (claims.azp && claims.azp !== this.clientId)) throw new Error();
      return { subject: claims.sub, email: claims.email, emailVerified: true, ...(claims.hd ? { hostedDomain: claims.hd } : {}) };
    } catch { fail(401, 'google_verification_failed', 'auth', 'Google sign-in could not be verified. Try signing in again.'); }
  }
}
interface GoogleTransaction { state: string; cookieHash: string; nonce: string; verifier: string; returnTo: string; expiresAt: number; }
export class GoogleLogin {
  constructor(readonly store: Store, readonly auth: Auth, readonly provider: GoogleProvider) {}
  start(returnTo: string): { authorizationUrl: string; cookie: string } {
    if (returnTo !== '/' && !/^\/connect\?request=[a-f0-9-]{36}$/.test(returnTo)) fail(400, 'login_return_invalid', 'validation', 'Return location is not supported.');
    const state = secret(); const cookie = secret(); const nonce = secret(); const verifier = secret();
    this.store.transaction(() => {
      for (const transaction of this.store.all<GoogleTransaction>('google_login')) if (transaction.expiresAt <= Date.now()) this.store.delete('google_login', transaction.state);
      if (this.store.all('google_login').length >= 1000) fail(429, 'login_capacity', 'busy', 'Too many pending sign-ins. Try later.');
      this.store.admit(); this.store.put('google_login', state, { state, cookieHash: sha256(cookie), nonce, verifier, returnTo, expiresAt: Date.now() + 600_000 } satisfies GoogleTransaction);
    });
    return { authorizationUrl: this.provider.authorizationUrl(state, nonce, sha256(verifier)), cookie };
  }
  async callback(state: string, cookie: string, code: string, denied = false): Promise<{ location: string; sessionId?: string }> {
    const transaction = this.store.transaction(() => {
      const value = this.store.get<GoogleTransaction>('google_login', state);
      if (!value || value.expiresAt <= Date.now() || !secretMatches(cookie, value.cookieHash)) fail(401, 'google_state_invalid', 'auth', 'This sign-in has expired or belongs to another browser.');
      this.store.delete('google_login', state); return value;
    });
    try {
      if (denied || !code || code.length > 4096) fail(401, 'google_cancelled', 'auth', 'Google sign-in was cancelled.');
      const identity = await this.provider.exchange(code, transaction.verifier, transaction.nonce);
      return { location: transaction.returnTo, sessionId: this.auth.googleLogin(identity).sessionId };
    } catch (error) {
      const reason = error instanceof CloudError && ['google_cancelled', 'google_identity_denied', 'google_identity_conflict'].includes(error.error.code) ? error.error.code : 'google_verification_failed';
      return { location: transaction.returnTo + (transaction.returnTo.includes('?') ? '&' : '?') + 'authError=' + reason };
    }
  }
}
