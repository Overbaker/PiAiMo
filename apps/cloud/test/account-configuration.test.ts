// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { AccountConfigurationReloader } from '../src/account-configuration.js';
import { Auth, credentialHash } from '../src/auth.js';
import { Store } from '../src/store.js';

const waitFor = async (condition: () => boolean): Promise<void> => {
  const deadline = Date.now() + 3_000;
  while (!condition()) {
    if (Date.now() >= deadline) throw new Error('Timed out waiting for account configuration reload.');
    await new Promise(resolve => setTimeout(resolve, 20));
  }
};

test('account configuration hot reload is atomic and rejects invalid replacements', async () => {
  const root = mkdtempSync(join(tmpdir(), 'aimo-account-configuration-'));
  const path = join(root, 'accounts.json');
  const original = { principalId: 'original', accountName: 'original', displayName: 'Original', credentialHash: credentialHash('original-password') };
  writeFileSync(path, JSON.stringify([original]));
  const store = new Store(join(root, 'data'), true);
  const auth = new Auth(store, [original]);
  const session = auth.createSession(original.principalId);
  const events: string[] = [];
  const reloader = new AccountConfigurationReloader(path, auth, { reloaded: count => events.push('reloaded:' + count), rejected: () => events.push('rejected') });
  try {
    reloader.start();
    const replacement = { principalId: 'new-user', accountName: 'new-user', displayName: 'New User', google: { email: 'new-user@gmail.com' } };
    const staged = join(root, 'accounts.next.json');
    writeFileSync(staged, JSON.stringify([replacement])); renameSync(staged, path);
    await waitFor(() => auth.accounts[0]?.principalId === replacement.principalId);
    assert.equal(auth.googleLogin({ subject: 'new-google-subject', email: replacement.google.email, emailVerified: true }).session.principal.principalId, replacement.principalId);
    assert.throws(() => auth.session({ kind: 'user', principalId: original.principalId, sessionId: session.sessionId, csrfToken: session.session.csrfToken }), /no longer configured/);
    writeFileSync(path, '[]');
    assert.equal(reloader.reload(), false);
    assert.equal(auth.accounts[0]?.principalId, replacement.principalId);
    assert.ok(events.includes('reloaded:1')); assert.ok(events.includes('rejected'));
  } finally {
    reloader.close(); store.close(); rmSync(root, { recursive: true, force: true });
  }
});
