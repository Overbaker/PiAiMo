// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { aclForgetResult, workspaceRootKey } from '../src/local-agent/srt-acl.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { AclCleanup } from '../src/local-agent/srt-acl.js';

test('P7 ACL cleanup journal follows the model and releases are idempotent', async () => {
  const event = fc.record({
    root: fc.integer({ min: 0, max: 3 }),
    action: fc.constantFrom('record', 'drop', 'release'),
    outcome: fc.constantFrom('released', 'pending', 'failed'),
    repeats: fc.integer({ min: 2, max: 4 }),
  });
  await fc.assert(fc.asyncProperty(
    fc.array(event, { minLength: 1, maxLength: 20 }),
    async events => {
      const directory = mkdtempSync(join(tmpdir(), 'aimo-acl-pbt-'));
      try {
        const cleanup = new AclCleanup(directory);
        const roots = Array.from({ length: 4 }, (_, i) => join(directory, 'workspace-' + i));
        const model = new Set<string>();
        const check = () => {
          const expected = [...model].sort();
          assert.deepEqual(cleanup.roots().sort(), expected);
          assert.deepEqual(new AclCleanup(directory).roots().sort(), expected);
          for (const root of roots) {
            assert.equal(cleanup.has(root), model.has(root));
            assert.equal(cleanup.pendingRelease(workspaceRootKey(root)), false);
          }
        };
        check();
        for (const event of events) {
          const root = roots[event.root]!;
          if (event.action === 'record') {
            cleanup.record(root);
            model.add(root);
          } else if (event.action === 'drop') {
            cleanup.drop(root);
            model.delete(root);
          } else {
            if (event.outcome === 'released') model.delete(root);
            else model.add(root);
            for (let i = 0; i < event.repeats; i++) {
              assert.equal(await cleanup.release(root, async path => {
                assert.equal(path, root);
                return event.outcome;
              }), event.outcome);
              check();
            }
          }
          check();
        }
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    },
  ), { numRuns: 50 });
});


test('forget preserves pending roots and refuses failed or malformed responses', () => {
  assert.equal(aclForgetResult(0, JSON.stringify([{ path: 'D:\\work', status: 'removed' }])), 'released');
  assert.equal(aclForgetResult(0, JSON.stringify([{ path: 'D:\\work', status: 'pending' }])), 'pending');
  for (const status of ['failed', 'dropped', 'unexpected']) assert.equal(aclForgetResult(0, JSON.stringify([{ path: 'D:\\work', status }])), 'failed');
  for (const value of ['', '{}', 'null', '[null]']) assert.equal(aclForgetResult(0, value), 'failed');
  assert.equal(aclForgetResult(1, '[]'), 'failed'); assert.equal(aclForgetResult(null, '[]'), 'failed');
});

test('pending dominates released roots regardless of ordering or repetition', () => {
  fc.assert(fc.property(fc.array(fc.constantFrom('removed', 'absent', 'pending')), statuses => {
    const rows = statuses.map(status => ({ path: 'D:\\work', status }));
    const expected = statuses.includes('pending') ? 'pending' : 'released';
    assert.equal(aclForgetResult(0, JSON.stringify(rows)), expected);
    assert.equal(aclForgetResult(0, JSON.stringify([...rows].reverse().concat(rows))), expected);
  }));
});

test('physical root keys normalize Windows case, separators and trailing separators', () => {
  assert.equal(workspaceRootKey('D:\\Work\\', 'win32'), workspaceRootKey('d:/work', 'win32'));
  assert.equal(workspaceRootKey('\\\\server\\share\\Work\\', 'win32'), workspaceRootKey('//SERVER/share/work', 'win32'));
});
