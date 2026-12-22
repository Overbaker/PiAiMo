// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { packageWindowsLocalTools } from './local-agent-windows-tools.mjs';
import { assertNoReleasePrivateState } from './release-private-state.mjs';
const productConfig = JSON.parse(readFileSync(new URL('../piaimo.config.json', import.meta.url), 'utf8'));

const root = resolve(import.meta.dirname, '..');
const source = resolve(process.argv[2] ?? join(root, 'AiMoOutput'));
const runtime = resolve(process.argv[3] ?? join(root, '.aimo-build/node-runtime'));
assertNoReleasePrivateState(source);
const releases = join(root, '.aimo-build/releases');
mkdirSync(releases, { recursive: true });
const staging = mkdtempSync(join(releases, 'windows-'));
const output = join(staging, 'AiMoOutput');
for (const file of ['AiMo.Launcher.exe', 'lib/AiMo.Router.exe', 'lib/AiMo.Editor.exe', 'net48/AiMo.Rhino.rhp',
  'net48/AiMo.Grasshopper.gha', 'net8/AiMo.Rhino.rhp', 'net8/AiMo.Grasshopper.gha']) {
  const bytes = readFileSync(join(source, file));
  if (bytes[0] !== 0x4d || bytes[1] !== 0x5a) throw new Error('Windows PE required: ' + file);
}
cpSync(source, output, { recursive: true });
cpSync(join(root, 'deploy/workbench/windows/AiMo.rui'), join(output, 'AiMo.rui'));
for (const name of ['Start-AiMo.cmd', 'Login-AiMo.cmd'])
  writeFileSync(join(output, name), readFileSync(join(root, 'deploy/workbench/windows', name), 'utf8').replace(/\r?\n/g, '\r\n'));
const connector = join(output, 'lib/connector');
if (existsSync(connector)) throw new Error('Build output already contains Connector; use a clean .NET build output.');
const app = join(connector, 'app'); mkdirSync(app, { recursive: true });
// Build the consent helper from this checkout; never accept a helper path from deployment input.
execFileSync('dotnet', ['build', join(root, 'AiMo.FolderAccess/AiMo.FolderAccess.csproj'), '-c', 'Release', '--nologo', '-v:q'], { cwd: root, stdio: 'pipe' });
const folderHelper = readFileSync(join(root, '.aimo-build/folder-access/net48/AiMo.FolderAccess.exe'));
if (folderHelper[0] !== 0x4d || folderHelper[1] !== 0x5a) throw new Error('Windows PE folder helper required');
writeFileSync(join(connector, 'AiMo.FolderAccess.exe'), folderHelper);
writeFileSync(join(connector, 'folder-access.identity.json'), JSON.stringify({ schemaVersion: 'aimo.folder-access/v1',
  file: 'AiMo.FolderAccess.exe', sha256: createHash('sha256').update(folderHelper).digest('hex') }, null, 2) + '\n');

for (const name of ['package.json', 'package-lock.json', '.nvmrc']) cpSync(join(root, name), join(app, name));
for (const name of ['apps/connector', 'packages/contracts']) {
  mkdirSync(join(app, name), { recursive: true });
  for (const item of ['package.json', 'README.md', 'dist']) cpSync(join(root, name, item), join(app, name, item), { recursive: true });
}
execFileSync('npm', ['ci', '--offline', '--omit=dev', '--workspace=@aimo/connector', '--workspace=@aimo/contracts', '--no-audit', '--no-fund', '--ignore-scripts'], { cwd: app, stdio: 'pipe' });
const localAgentRoot = join(app, 'apps/connector');
const srtVersion = JSON.parse(readFileSync(join(app, 'node_modules/@anthropic-ai/sandbox-runtime/package.json'), 'utf8')).version;
const piVersion = JSON.parse(readFileSync(join(app, 'node_modules/@earendil-works/pi-coding-agent/package.json'), 'utf8')).version;
if (srtVersion !== '0.0.81' || piVersion !== '1.5.0') throw new Error('Local agent runtime version mismatch.');
await packageWindowsLocalTools(join(localAgentRoot, 'pi-tools'));
const localAgentFiles = [
  'pi-tools/bin/rg.exe',
  'pi-tools/bin/fd.exe',
  '../../node_modules/@anthropic-ai/sandbox-runtime/vendor/srt-win/x64/srt-win.exe',
  '../../node_modules/@earendil-works/pi-coding-agent/package.json',
  'dist/local-agent/srt-supervisor.js',
  'dist/local-agent/tool-executor.js',
  'dist/local-agent/limits.js',
];
writeFileSync(join(localAgentRoot, 'local-agent.identity.json'), JSON.stringify({ schemaVersion: 'aimo.local-agent/v1',
  srtVersion, piVersion, files: Object.fromEntries(localAgentFiles.map(path =>
    [path, createHash('sha256').update(readFileSync(resolve(localAgentRoot, path))).digest('hex')])) }, null, 2) + '\n');
for (const [name, target] of [['connector', 'apps/connector'], ['contracts', 'packages/contracts']]) {
  const link = join(app, 'node_modules/@aimo', name);
  if (!lstatSync(link).isSymbolicLink() || realpathSync(link) !== realpathSync(join(app, target))) throw new Error('Unexpected workspace link: ' + name);
  rmSync(link); cpSync(join(app, target), link, { recursive: true });
}
// npm CLI shims (symlinks) and Linux/macOS native prebuilds at every depth are not Windows runtime files.
const foreignBinary = (head) => head.length >= 4 && (head.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))
  || [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe].includes(head.readUInt32BE(0)));
for (const queue = [join(app, 'node_modules')]; queue.length;) {
  const directory = queue.pop();
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) { if (entry.name === '.bin') rmSync(path, { recursive: true }); else queue.push(path); }
    else if (entry.isFile() && foreignBinary(readFileSync(path).subarray(0, 4))) rmSync(path);
  }
}
mkdirSync(join(connector, 'runtime'), { recursive: true });
const expectedNode = '923a41f268ab49ede2e3363fbdd9e790609e385c6f3ca880b4ee9a56a8133e5a';
if (createHash('sha256').update(readFileSync(join(runtime, 'node.exe'))).digest('hex') !== expectedNode) throw new Error('Node 22.22.1 runtime hash mismatch.');
for (const name of ['node.exe', 'LICENSE', 'README.md']) cpSync(join(runtime, name), join(connector, 'runtime', name));
writeFileSync(join(connector, 'launcher.json'), JSON.stringify({ schemaVersion: 'aimo.connector.deployment/v1',
  nodePath: 'runtime/node.exe', entryPoint: 'app/apps/connector/dist/main.js', cloudUrl: productConfig.cloudUrl,
  firstRun: 'browser-login' }, null, 2) + '\n');
assertNoReleasePrivateState(output);
const hashes = []; const queue = [output];
while (queue.length) {
  const directory = queue.pop();
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) queue.push(path);
    else if (entry.isFile()) {
      const bytes = readFileSync(path);
      if (bytes.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))) throw new Error('ELF file in Windows output: ' + relative(output, path));
      if (['pairing.json', 'journal.sqlite', 'auth.json', 'accounts.json', 'cloud.env'].includes(entry.name)) throw new Error('Private state in release: ' + entry.name);
      hashes.push(createHash('sha256').update(bytes).digest('hex') + '  ' + relative(output, path).replaceAll('\\', '/'));
    } else throw new Error('Non-portable link or special file in release: ' + relative(output, path));
  }
}
writeFileSync(join(output, 'SHA256SUMS'), hashes.sort().join('\n') + '\n');
const archive = join(staging, 'AiMoOutput.zip');
execFileSync('python3', ['-c', 'import zipfile,pathlib,sys\nroot=pathlib.Path(sys.argv[1])\nwith zipfile.ZipFile(sys.argv[2],"w",zipfile.ZIP_DEFLATED) as z:\n for p in sorted(root.rglob("*")):\n  if p.is_file(): z.write(p,"AiMoOutput/"+p.relative_to(root).as_posix())', output, archive], { stdio: 'pipe' });
const sha256 = createHash('sha256').update(readFileSync(archive)).digest('hex');
writeFileSync(archive + '.sha256', sha256 + '  AiMoOutput.zip\n');
console.log(JSON.stringify({ archive: relative(root, archive), sha256, files: hashes.length, runtime: 'Node 22.22.1 win-x64' }, null, 2));
