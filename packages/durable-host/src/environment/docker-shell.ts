// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
export const dockerShell = String.raw`
import { spawn } from 'node:child_process';
import { open, unlink } from 'node:fs/promises';
const [cwd, outputPath, optionsJson, ...argv] = process.argv.slice(1);
const options = JSON.parse(optionsJson);
const file = outputPath ? await open(outputPath, 'wx', 0o600) : undefined;
let bytes = 0, lines = 0, tail = Promise.resolve();
const child = spawn(argv[0], argv.slice(1), { cwd, stdio: ['ignore','pipe','pipe'], detached: false });
for (const [stream, output] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
  stream.on('data', chunk => {
    bytes += chunk.length;
    for (const value of chunk) if (value === 10) lines++;
    stream.pause();
    const written = file ? tail.then(() => file.write(chunk)) : Promise.resolve();
    const drained = output.write(chunk) ? Promise.resolve() : new Promise(resolve => output.once('drain', resolve));
    tail = Promise.all([written, drained]).then(() => { stream.resume(); });
  });
}
const code = await new Promise(resolve => {
  child.once('error', error => { process.stderr.write(error.message); resolve(127); });
  child.once('close', code => resolve(code ?? 1));
});
await tail;
if (file) {
  await file.close();
  if (bytes <= options.afterBytes && lines <= options.afterLines) await unlink(outputPath);
}
process.exitCode = code;
`;
