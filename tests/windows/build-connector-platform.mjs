// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { build } from 'esbuild';
import { readFile, writeFile, mkdir, copyFile } from 'node:fs/promises';
import { resolve, relative, join, extname } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const root = resolve(import.meta.dirname, '../..');
const sourceDirectory = import.meta.dirname;
const task = join(root, '.aimo-build/windows-connector-round3');
await mkdir(task, { recursive: true });
const runId = randomUUID();
const output = join(task, 'package-' + runId);
await mkdir(output);
const sources = new Map();
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const plugin = {
  name: 'capture-exact-inputs',
  setup(builder) {
    builder.onLoad({ filter: /\.(?:[cm]?js|ts|json)$/ }, async args => {
      const contents = await readFile(args.path);
      sources.set(relative(root, args.path).replaceAll('\\', '/'), { sha256: hash(contents), bytes: contents.length });
      return { contents: contents.toString('utf8'), loader: extname(args.path) === '.json' ? 'json' : extname(args.path) === '.ts' ? 'ts' : 'js' };
    });
  },
};
const common = {
  bundle: true, platform: 'node', format: 'esm', target: 'node24', metafile: true,
  banner: { js: "import { createRequire as __aimoCreateRequire } from 'node:module'; const require = __aimoCreateRequire(import.meta.url);" },
  external: ['bufferutil', 'utf-8-validate'], plugins: [plugin], logLevel: 'warning',
};
const suite = await build({ ...common, entryPoints: [join(sourceDirectory, 'connector-platform-suite.ts')], outfile: join(output, 'suite-library.mjs') });
await build({ ...common, entryPoints: [join(root, 'apps/connector/src/security.ts')], outfile: join(output, 'security-library.mjs') });
for (const [source, destination] of [['connector-platform-network-guard.cjs', 'network-guard.cjs'], ['connector-platform-driver.test.mjs', 'driver.test.mjs'], ['run-connector-platform.ps1', 'run-platform.ps1']]) {
  const filename = join(sourceDirectory, source);
  const contents = await readFile(filename);
  sources.set(relative(root, filename).replaceAll('\\', '/'), { sha256: hash(contents), bytes: contents.length });
  await copyFile(filename, join(output, destination));
}
await writeFile(join(output, 'RUN-ID'), runId);
await writeFile(join(output, 'SOURCE-HASHES.json'), JSON.stringify({ head: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(), capturedInputs: Object.fromEntries([...sources].sort()), runtime: 'Windows Node >=22.19, actual version recorded remotely', hostCalls: 0 }, null, 2));
await writeFile(join(output, 'ESBUILD-META.json'), JSON.stringify(suite.metafile, null, 2));
for (const [name, expected] of sources) {
  if (hash(await readFile(join(root, name))) !== expected.sha256) throw new Error('Input changed during packaging: ' + name);
}
for (const name of ['suite-library.mjs', 'security-library.mjs', 'driver.test.mjs', 'network-guard.cjs']) execFileSync(process.execPath, ['--check', join(output, name)], { stdio: 'pipe' });
const files = ['suite-library.mjs', 'security-library.mjs', 'driver.test.mjs', 'network-guard.cjs', 'run-platform.ps1', 'RUN-ID', 'SOURCE-HASHES.json', 'ESBUILD-META.json'];
const sums = [];
for (const name of files) sums.push(hash(await readFile(join(output, name))) + '  ' + name);
await writeFile(join(output, 'SHA256SUMS'), sums.join('\n') + '\n');
const archive = output + '.tar.gz';
execFileSync('tar', ['-czf', archive, '-C', output, '.']);
const result = { runId, packageDirectory: output, archive, sha256: hash(await readFile(archive)), files: files.length + 1, tests: 15, localValidation: 'Node syntax only; Windows tests not run on Linux' };
await writeFile(join(task, 'PACKAGE.json'), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result));
