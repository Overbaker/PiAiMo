// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync, lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

/** Validate exactly the tree NSIS will embed, including unlisted files and links. */
export function validateInstallerPayload(payload) {
  const seen = new Map();
  const lines = readFileSync(join(payload, 'SHA256SUMS'), 'utf8').trim().split('\n');
  for (const line of lines) {
    const match = /^([a-f0-9]{64})  (.+)$/.exec(line);
    if (!match) throw new Error('Invalid payload manifest');
    const [hash, name] = match.slice(1);
    if (/["$:\\\x00-\x1f]/.test(name) || name.startsWith('/') || name.split('/').some(p => !p || p === '.' || p === '..' || /[. ]$/.test(p)))
      throw new Error('Unsafe manifest path');
    const key = name.toLowerCase();
    if (seen.has(key)) throw new Error('Duplicate manifest path');
    seen.set(key, { name, hash });
  }
  const actual = new Set();
  function walk(directory, prefix = '') {
    if (!lstatSync(directory).isDirectory() || lstatSync(directory).isSymbolicLink()) throw new Error('Unsafe payload directory');
    for (const entry of readdirSync(directory)) {
      const name = prefix + entry, path = join(directory, entry), info = lstatSync(path);
      if (info.isSymbolicLink()) throw new Error('Payload links are forbidden');
      if (info.isDirectory()) { walk(path, name + '/'); continue; }
      if (!info.isFile()) throw new Error('Payload special files are forbidden');
      if (name === 'SHA256SUMS') continue;
      const record = seen.get(name.toLowerCase());
      if (!record || record.name !== name || actual.has(name.toLowerCase())) throw new Error('Unlisted or conflicting payload file: ' + name);
      if (/^(pairing\.json|journal\.sqlite.*|accounts\.json|auth\.json|cloud\.env)$/i.test(entry)) throw new Error('Private state in payload');
      const bytes = readFileSync(path);
      if (bytes.subarray(0, 4).equals(Buffer.from([127, 69, 76, 70]))) throw new Error('ELF in Windows payload');
      if (createHash('sha256').update(bytes).digest('hex') !== record.hash) throw new Error('Payload hash mismatch: ' + name);
      actual.add(name.toLowerCase());
    }
  }
  walk(payload);
  if (actual.size !== seen.size) throw new Error('Manifest files missing');
  return [...seen.values()].map(entry => entry.name);
}
