// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { AuthSession, Device, Principal } from '@aimo/contracts';
import { assertContract } from '@aimo/contracts';
import { Store, fail, id } from './store.js';
import type { ExecutionRecord, RunRecord } from './records.js';

export interface Account { principalId: string; accountName: string; displayName: string; credentialHash?: string; projectIds?: string[]; google?: { email?: string; subject?: string }; }
export interface GoogleIdentity { subject: string; email: string; emailVerified: boolean; hostedDomain?: string; }
export type Actor = { kind: 'user'; principalId: string; sessionId: string; csrfToken: string } | { kind: 'device'; deviceId: string };
interface SessionRecord { principalId: string; csrfToken: string; expiresAt: string; }
export interface DeviceRecord { device: Device; credentialHash: string; deviceIdentity: string; legacyProjectId?: string; ownershipEvidence?: { confirmedBy: string; confirmedAt: string }; }
export const secret = (): string => randomBytes(32).toString('base64url');
export function credentialHash(credential: string, salt = randomBytes(16).toString('hex')): string { return salt + ':' + scryptSync(credential, salt, 32).toString('hex'); }
export function validateAccounts(accounts: Account[]): void {
  if (!Array.isArray(accounts) || !accounts.length) throw new Error('At least one administrator-provisioned account is required.');
  const names = new Set<string>();
  const principals = new Set<string>(); const googleEmails = new Set<string>(); const googleSubjects = new Set<string>();
  for (const account of accounts) {
    const email = account?.google?.email?.trim().toLowerCase(); const subject = account?.google?.subject;
    if (!account || !account.principalId || names.has(account.accountName) || principals.has(account.principalId) || (account.credentialHash !== undefined && !/^[^:]+:[a-f0-9]{64}$/.test(account.credentialHash)) || (!account.credentialHash && !email && !subject) || (email && (!/^[^@\s]+@[^@\s]+$/.test(email) || googleEmails.has(email))) || (subject && (subject.length > 255 || googleSubjects.has(subject)))) throw new Error('Invalid or duplicate account configuration.');
    names.add(account.accountName); principals.add(account.principalId); if (email) googleEmails.add(email); if (subject) googleSubjects.add(subject);
  }
}
function matches(credential: string, hash: string): boolean {
  const [salt, expected] = hash.split(':');
  if (!salt || !expected || !/^[a-f0-9]{64}$/.test(expected)) return false;
  return timingSafeEqual(scryptSync(credential, salt, 32), Buffer.from(expected, 'hex'));
}
export class Auth {
  private readonly dummyHash = credentialHash(secret());
  constructor(readonly store: Store, readonly accounts: Account[]) {
    validateAccounts(accounts);
  }
  replaceAccounts(accounts: Account[]): void { validateAccounts(accounts); this.accounts.splice(0, this.accounts.length, ...accounts); }
  principal(principalId: string): Principal {
    const account = this.accounts.find(a => a.principalId === principalId) ?? fail(401, 'session_revoked', 'auth', 'Account is no longer configured.');
    const projectIds = [...new Set([...(account.projectIds ?? []), ...this.store.all<{ principalId: string; projectId: string }>('membership').filter(m => m.principalId === principalId).map(m => m.projectId)])];
    return assertContract<Principal>('Principal', { principalId, accountName: account.accountName, displayName: account.displayName, projectIds, permissions: ['project.read', 'project.write', 'device.manage'] });
  }
  login(accountName: string, credential: string): { sessionId: string; session: AuthSession } {
    const account = this.accounts.find(a => a.accountName === accountName);
    // Hash even unknown names so the response does not trivially reveal the account list.
    const valid = matches(credential, account?.credentialHash ?? this.dummyHash);
    if (!account?.credentialHash || !valid) fail(401, 'invalid_credentials', 'auth', 'Invalid account or credential.');
    return this.createSession(account.principalId);
  }
  createSession(principalId: string): { sessionId: string; session: AuthSession } {
    this.principal(principalId);
    const sessionId = secret(); const csrfToken = secret(); const expiresAt = new Date(Date.now() + 8 * 3600_000).toISOString();
    this.store.put('auth', sessionId, { principalId, csrfToken, expiresAt });
    return { sessionId, session: { principal: this.principal(principalId), csrfToken, expiresAt } };
  }
  googleLogin(identity: GoogleIdentity): { sessionId: string; session: AuthSession } {
    if (typeof identity.subject !== 'string' || !identity.subject || identity.subject.length > 255 || typeof identity.email !== 'string' || identity.emailVerified !== true) fail(403, 'google_identity_denied', 'auth', 'Google identity is not authorized.');
    const email = identity.email.trim().toLowerCase();
    const key = 'https://accounts.google.com:' + identity.subject;
    return this.store.transaction(() => {
      this.store.admit();
      const binding = this.store.get<{ principalId: string }>('google_identity', key);
      const account = binding
        ? this.accounts.find(account => account.principalId === binding.principalId && account.google)
        : this.accounts.find(account => account.google?.subject === identity.subject)
          ?? this.accounts.find(account => !account.google?.subject && account.google?.email?.trim().toLowerCase() === email && (email.endsWith('@gmail.com') || (!!identity.hostedDomain && email.endsWith('@' + identity.hostedDomain.toLowerCase()))));
      if (!account?.google || (account.google.subject && account.google.subject !== identity.subject)) fail(403, 'google_identity_denied', 'auth', 'Google identity is not authorized.');
      const existing = this.store.get<{ subject: string }>('google_principal', account.principalId);
      if (existing && existing.subject !== identity.subject) fail(403, 'google_identity_conflict', 'auth', 'This account already has a different Google identity.');
      this.store.put('google_identity', key, { principalId: account.principalId });
      this.store.put('google_principal', account.principalId, { subject: identity.subject });
      return this.createSession(account.principalId);
    });
  }
  authenticate(cookie: string | undefined, authorization: string | undefined, allowDevice = false): Actor {
    if (allowDevice && authorization?.startsWith('Bearer ')) return this.device(authorization.slice(7), true);
    const sessionId = /(?:^|;\s*)aimo_session=([^;]+)/.exec(cookie ?? '')?.[1];
    const session = sessionId && this.store.get<SessionRecord>('auth', sessionId);
    if (!session || Date.parse(session.expiresAt) <= Date.now()) fail(401, 'authentication_required', 'auth', 'Sign in to access this resource.');
    this.principal(session.principalId);
    return { kind: 'user', principalId: session.principalId, sessionId: sessionId as string, csrfToken: session.csrfToken };
  }
  device(token: string, allowRecovery = false): Extract<Actor, { kind: 'device' }> {
    const record = this.store.all<DeviceRecord>('device').find(record => matches(token, record.credentialHash));
    if (!record || (record.device.connectionState === 'revoked' && !allowRecovery)) fail(401, 'device_unauthorized', 'auth', 'Device credential is invalid or revoked.');
    return { kind: 'device', deviceId: record.device.deviceId };
  }
  session(actor: Actor): AuthSession {
    if (actor.kind !== 'user') fail(403, 'user_required', 'auth', 'A browser session is required.');
    const record = this.store.get<SessionRecord>('auth', actor.sessionId);
    if (!record || Date.parse(record.expiresAt) <= Date.now()) fail(401, 'session_expired', 'auth', 'Browser session is expired or revoked.');
    return { principal: this.principal(actor.principalId), csrfToken: record.csrfToken, expiresAt: record.expiresAt };
  }
  authorize(actor: Actor, projectId: string): void {
    if (actor.kind === 'device') fail(403, 'execution_required', 'auth', 'Device access requires an assigned execution.');
    if (!this.principal(actor.principalId).projectIds.includes(projectId)) fail(403, 'project_forbidden', 'auth', 'Project access is not granted.');
  }
  ownDevice(principalId: string, deviceId: string, projectId?: string): Device {
    const principal = this.principal(principalId);
    if (projectId && !principal.projectIds.includes(projectId)) fail(403, 'project_forbidden', 'auth', 'Project access is not granted.');
    const device = this.store.require<DeviceRecord>('device', deviceId).device;
    if (!device.ownerPrincipalId || device.ownerPrincipalId !== principalId) fail(403, 'device_forbidden', 'auth', 'Only the device owner can use or manage this device.');
    return device;
  }
  useDevice(principalId: string, deviceId: string, projectId?: string): Device {
    const device = this.ownDevice(principalId, deviceId, projectId);
    if (device.connectionState === 'revoked') fail(403, 'device_revoked', 'auth', 'Device access has been revoked.');
    return device;
  }
  executionDevice(execution: ExecutionRecord): Device {
    const run = this.store.require<RunRecord>('run', execution.submit.runId);
    if (run.projectId !== execution.submit.projectId || run.run.conversationId !== execution.submit.conversationId) fail(403, 'execution_forbidden', 'auth', 'Execution does not match its recorded task.');
    return this.useDevice(run.principalId, execution.submit.target.deviceId, execution.submit.projectId);
  }
  assignedExecution(deviceId: string, executionId: string): ExecutionRecord {
    const execution = this.store.require<ExecutionRecord>('execution', executionId);
    if (!execution.sent || execution.submit.target.deviceId !== deviceId) fail(403, 'execution_forbidden', 'auth', 'Execution was not assigned to this device.');
    return execution;
  }
  grant(principalId: string, projectId: string): void { this.store.put('membership', principalId + ':' + projectId, { principalId, projectId }); }
  logout(actor: Actor): void { if (actor.kind === 'user') this.store.delete('auth', actor.sessionId); }
}
