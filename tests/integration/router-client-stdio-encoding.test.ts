// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// deferred-defect-sweep 11.36: aimo_router_client.py must not use the implicit locale encoding for
// stdin/stdout. PYTHONIOENCODING=cp950 gives the same stdio codec a Windows cp950 (Big5) locale gives
// a piped Python process, so this reproduces the original failure on any OS.
const scripts = resolve(import.meta.dirname, '../../skills/aimo/scripts');
const cjkScript = '// 建立一個球體 — 測試\nreturn "完成";\n';
const probe = (fixStdio: boolean) => [
  'import sys',
  `sys.path.insert(0, ${JSON.stringify(scripts)})`,
  'import aimo_router_client as client',
  fixStdio ? 'client._use_utf8_stdio()' : 'pass',
  'text = sys.stdin.read()',
  'print(text, end="")',
].join('\n');

function run(fixStdio: boolean) {
  return spawnSync('python3', ['-c', probe(fixStdio)], {
    input: Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(cjkScript, 'utf8')]),
    env: { ...process.env, PYTHONIOENCODING: 'cp950', PYTHONUTF8: '0', LC_ALL: 'C' },
  });
}

test('router client reads BOM-prefixed CJK stdin and prints CJK under a cp950 stdio codec', () => {
  const fixed = run(true);
  assert.equal(fixed.status, 0, fixed.stderr.toString('utf8'));
  assert.equal(fixed.stdout.toString('utf8'), cjkScript);
});

test('the cp950 probe is a real control: without the fix the same input does not round-trip', () => {
  const broken = run(false);
  assert.ok(broken.status !== 0 || broken.stdout.toString('utf8') !== cjkScript,
    'probe must reproduce the implicit-encoding defect, otherwise the positive case proves nothing');
});

test('router client main() switches stdio to UTF-8 before anything reads or prints', () => {
  const source = readFileSync(resolve(scripts, 'aimo_router_client.py'), 'utf8');
  const main = source.slice(source.indexOf('def main('));
  assert.match(main.split('\n').slice(1, 3).join('\n'), /^\s+_use_utf8_stdio\(\)/m);
});
