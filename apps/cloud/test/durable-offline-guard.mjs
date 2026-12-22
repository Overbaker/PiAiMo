// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';
import { resolve, basename } from 'node:path';

const forbidden = ['/var/lib/aimo-model', '/etc/aimo', '/root/.codex'];
const checkPath = path => {
  if (!(typeof path === 'string' || path instanceof URL || Buffer.isBuffer(path))) return;
  const absolute = resolve(path instanceof URL ? fileURLToPath(path) : String(path));
  if (forbidden.some(root => absolute === root || absolute.startsWith(root + '/'))) throw new Error('Offline tests prohibit protected configuration reads');
};
for (const name of ['readFileSync', 'openSync', 'readdirSync', 'createReadStream']) {
  const original = fs[name]; fs[name] = function(path, ...args) { checkPath(path); return original.call(this, path, ...args); };
}
for (const name of ['readFile', 'open', 'readdir']) {
  const original = fsp[name]; fsp[name] = function(path, ...args) { checkPath(path); return original.call(this, path, ...args); };
}
const checkNetwork = input => {
  if ((input instanceof URL ? input.protocol : typeof input === 'string' ? new URL(input).protocol : undefined) === 'data:') return;
  const host = input instanceof URL ? input.hostname : typeof input === 'string' ? new URL(input).hostname
    : input?.hostname ?? input?.host ?? 'localhost';
  if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(host)) throw new Error('Offline tests prohibit external network requests');
};
const fetch = globalThis.fetch;
globalThis.fetch = (input, ...args) => { checkNetwork(input instanceof Request ? input.url : input); return fetch(input, ...args); };
for (const module of [http, https]) for (const name of ['request', 'get']) {
  const original = module[name]; module[name] = function(input, ...args) { checkNetwork(input); return original.call(this, input, ...args); };
}
for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync']) {
  const original = childProcess[name]; childProcess[name] = function(command, ...args) {
    if (/^dotnet(?:\.exe)?$/i.test(basename(command))) throw new Error('Offline tests prohibit dotnet');
    if (name === 'spawn' && command === process.execPath && Array.isArray(args[0]) && args[0][0]?.endsWith('/packages/experience-memory/src/host.ts')) {
      const options = args[1] ?? {};
      return original.call(this, command, ['--import', import.meta.url, '--import', 'tsx', ...args[0]], { ...options,
        env: { ...options.env, TSX_TSCONFIG_PATH: fileURLToPath(new URL('./durable-runtime-validation.tsconfig.json', import.meta.url)) } });
    }
    return original.call(this, command, ...args);
  };
}
syncBuiltinESMExports();
