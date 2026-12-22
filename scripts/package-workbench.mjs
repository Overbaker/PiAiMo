// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve, join, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { sourceProvenance, previousReleaseCommit, assertUnchangedSource } from './release-provenance.mjs';

if (process.argv.includes('--help')) {
  console.log('Usage: node scripts/package-workbench.mjs [--require-ancestor COMMIT] [--previous-release DIRECTORY] [--compile-sidecar]');
  process.exit(0);
}

const repository = resolve(import.meta.dirname, '..');
const requiredAncestors = [];
// Opt-in: the candidate compile sidecar needs a .NET 8 SDK on the build host, which the pure-Node
// release path does not. A release either carries it and records its reference versions, or says so
// by their absence; nothing in between.
let compileSidecar = false;
for (let index = 2; index < process.argv.length; index += 1) {
  const option = process.argv[index];
  if (option === '--compile-sidecar') { compileSidecar = true; continue; }
  const value = process.argv[index + 1];
  if (!value || !['--require-ancestor', '--previous-release'].includes(option)) throw new Error('Use --require-ancestor COMMIT, --previous-release DIRECTORY or --compile-sidecar.');
  requiredAncestors.push(option === '--previous-release' ? previousReleaseCommit(resolve(value)) : value);
  index += 1;
}
const provenance = sourceProvenance(repository, requiredAncestors);
const releases = join(repository, '.aimo-build', 'releases');
mkdirSync(releases, { recursive: true });
const build = mkdtempSync(join(releases, 'source-build-'));
const root = join(build, 'source'); mkdirSync(root);
const sourceArchive = join(build, 'source.tar');
execFileSync('git', ['archive', '--format=tar', '-o', sourceArchive, provenance.sourceCommit], { cwd: repository });
execFileSync('tar', ['-xf', sourceArchive, '-C', root]);
// Build in the clean export so retired or stale working-tree dist files cannot leak in.
for (const args of [['ci', '--no-audit', '--no-fund'], ['run', 'build'], ['run', 'build:skills']]) {
  execFileSync('npm', args, { cwd: root, stdio: ['ignore', 2, 2] });
}
assertUnchangedSource(provenance, sourceProvenance(repository, requiredAncestors));
const required = ['packages/contracts/dist', 'packages/host-api/dist', 'packages/durable-host/dist', 'packages/ext-aimo-core/dist', 'packages/ext-aimo-knowledge/dist', 'packages/ext-aimo-experience/dist', 'packages/ext-aimo-advisory-sidecar/dist', 'packages/ext-aimo-workers/dist', 'packages/ext-aimo-design-workflows/dist', 'packages/agent-orchestrator/dist', 'packages/agent-orchestrator/vendor/SOURCE-MANIFEST.json', 'packages/experience-memory/dist/host.js', 'packages/experience-memory/PROVENANCE.md', 'packages/hybrid-modeling/dist/runtime/compute-child.js', 'services/knowledge/worker.py', 'services/knowledge/requirements.lock', 'apps/cloud/dist', 'apps/connector/dist', 'apps/web/dist', '.aimo-build/skills/manifest.json'];
for (const path of required) if (!existsSync(join(root, path))) throw new Error(`Missing ${path}; run npm run build and npm run build:skills first.`);
mkdirSync(releases, { recursive: true });
const staging = mkdtempSync(join(releases, 'aimo-workbench-'));
// mkdtemp creates mode 0700. Tar preserves the staging root as `.`, so make the
// extracted release traversable by the unprivileged service account.
chmodSync(staging, 0o755);
for (const path of ['package.json', 'package-lock.json', '.nvmrc']) cpSync(join(root, path), join(staging, path));
for (const path of ['packages/contracts', 'packages/host-api', 'packages/durable-host', 'packages/ext-aimo-core', 'packages/ext-aimo-knowledge', 'packages/ext-aimo-experience', 'packages/ext-aimo-advisory-sidecar', 'packages/ext-aimo-workers', 'packages/ext-aimo-design-workflows', 'packages/agent-orchestrator', 'packages/experience-memory', 'packages/hybrid-modeling', 'apps/cloud', 'apps/connector', 'apps/web']) {
  mkdirSync(join(staging, path), { recursive: true });
  for (const file of ['package.json', 'README.md', 'dist']) if (file !== 'README.md' || existsSync(join(root, path, file))) cpSync(join(root, path, file), join(staging, path, file), { recursive: true });
}
cpSync(join(root, 'packages/agent-orchestrator/vendor'), join(staging, 'packages/agent-orchestrator/vendor'), { recursive: true });
cpSync(join(root, 'packages/experience-memory/PROVENANCE.md'), join(staging, 'packages/experience-memory/PROVENANCE.md'));
mkdirSync(join(staging, 'services/knowledge'), { recursive: true });
for (const file of ['knowledge_index.py', 'documents.py', 'worker.py', 'requirements.in', 'requirements.lock', 'SOURCE-MANIFEST.json', 'README.md']) cpSync(join(root, 'services/knowledge', file), join(staging, 'services/knowledge', file));
cpSync(join(root, '.aimo-build/skills'), join(staging, 'skills'), { recursive: true });
cpSync(join(root, 'deploy/workbench'), join(staging, 'deploy'), { recursive: true });
const sidecar = compileSidecar ? packCompileSidecar(root, staging) : undefined;
// `provenance` itself stays untouched: assertUnchangedSource compares it against a fresh read, and an
// extra field here would make every release look like its source changed mid-build.
writeFileSync(join(staging, 'SOURCE.json'), JSON.stringify({ ...provenance, ...(sidecar ? { compileSidecar: sidecar } : {}) }, null, 2) + '\n');
const queue = [staging];
const hashes = [];
while (queue.length) {
  const directory = queue.pop();
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) queue.push(path);
    else if (entry.isFile()) hashes.push(`${createHash('sha256').update(readFileSync(path)).digest('hex')}  ${relative(staging, path).replaceAll('\\', '/')}`);
    else throw new Error(`Unexpected release file kind: ${path}`);
  }
}
writeFileSync(join(staging, 'SHA256SUMS'), hashes.sort().join('\n') + '\n');
assertUnchangedSource(provenance, sourceProvenance(repository, requiredAncestors));
const archive = staging + '.tar.gz';
execFileSync('tar', ['-czf', archive, '-C', staging, '.']);
const digest = createHash('sha256').update(readFileSync(archive)).digest('hex');
writeFileSync(archive + '.sha256', `${digest}  ${relative(releases, archive)}\n`);
console.log(JSON.stringify({ archive: relative(repository, archive), sha256: digest, files: hashes.length, ...provenance }, null, 2));

/**
 * Build the candidate compile sidecar and stage it with the exact reference set it must compile against.
 *
 * The references are the release's own copy of what the host reports at handshake: RhinoCommon, Rhino.UI
 * and Eto from the pinned package, plus the script base chain. They are taken from the already-extracted
 * NuGet cache with no network source configured, so a missing package fails the build instead of silently
 * pulling a different version. `AiMo.Rhino` really is emitted as a `.rhp`; it is staged under its own name
 * because Roslyn reads metadata by content and renaming it would only make the release harder to audit.
 */
function packCompileSidecar(root, staging) {
  const pinned = /<PackageReference Include="RhinoCommon" Version="([^"]+)"[^>]*Condition="'\$\(TargetFramework\)' == 'net8\.0'"/
    .exec(readFileSync(join(root, 'AiMo.Core/AiMo.Core.csproj'), 'utf8'));
  if (!pinned) throw new Error('Could not read the net8.0 RhinoCommon pin from AiMo.Core.csproj.');
  const version = pinned[1];
  const packages = process.env.NUGET_PACKAGES ?? join(process.env.HOME ?? '', '.nuget/packages');
  const rhino = join(packages, 'rhinocommon', version, 'lib/net48');
  if (!existsSync(rhino)) {
    const available = existsSync(join(packages, 'rhinocommon')) ? readdirSync(join(packages, 'rhinocommon')).join(', ') : 'none';
    throw new Error(`AiMo.Core pins RhinoCommon ${version}; the offline package cache has: ${available}. Releases must compile candidates against the pinned version.`);
  }
  // A cleared source list makes the restore provably offline: nothing can come from the network.
  const nuget = join(root, 'nuget.release.config');
  writeFileSync(nuget, `<configuration><packageSources><clear/><add key="offline" value="${packages}"/></packageSources></configuration>\n`);
  const build = (project, extra) => execFileSync('dotnet', ['build', project, '-c', 'Release', '--nologo', '-v', 'q', '--configfile', nuget, ...extra], { cwd: root, stdio: ['ignore', 2, 2] });
  build('AiMo.Compile.Service', []);
  // AiMo.Rhino targets net8.0-windows; building it off Windows needs the targeting pack switch.
  build('AiMo.Rhino', ['-f', 'net8.0-windows', '-p:EnableWindowsTargeting=true']);
  // GhCode candidates derive from AiMo.Grasshopper's script base and reference Grasshopper types.
  build('AiMo.Grasshopper', ['-f', 'net8.0-windows', '-p:EnableWindowsTargeting=true']);
  const ghPinned = /<PackageReference Include="Grasshopper" Version="([^"]+)"[^>]*Condition="'\$\(TargetFramework\)' == 'net8\.0-windows'"/
    .exec(readFileSync(join(root, 'AiMo.Grasshopper/AiMo.Grasshopper.csproj'), 'utf8'));
  if (!ghPinned) throw new Error('Could not read the net8.0-windows Grasshopper pin from AiMo.Grasshopper.csproj.');
  const grasshopper = join(packages, 'grasshopper', ghPinned[1], 'lib/net48');
  if (!existsSync(grasshopper)) throw new Error(`AiMo.Grasshopper pins Grasshopper ${ghPinned[1]}; it is not in the offline package cache.`);

  const binary = join(staging, 'services/compile/bin');
  const references = join(staging, 'services/compile/references');
  mkdirSync(binary, { recursive: true }); mkdirSync(references, { recursive: true });
  const built = join(root, 'AiMo.Compile.Service/bin/Release/net8.0');
  for (const name of readdirSync(built)) if (name.endsWith('.dll') || name.endsWith('.json')) cpSync(join(built, name), join(binary, name));

  const staged = [];
  const stage = (from, name) => {
    if (!existsSync(from)) throw new Error(`Compile sidecar reference is missing from the build: ${name}`);
    cpSync(from, join(references, name));
    staged.push({ name, sha256: createHash('sha256').update(readFileSync(from)).digest('hex') });
  };
  for (const name of ['RhinoCommon.dll', 'Rhino.UI.dll', 'Eto.dll']) stage(join(rhino, name), name);
  for (const name of ['AiMo.Common.dll', 'AiMo.Core.dll', 'AiMo.Rhino.rhp']) stage(join(root, 'AiMoOutput/net8', name), name);
  // The GhCode lane's extra set lives in gh/: the CSharpCode check reads only the top level, so it keeps
  // seeing exactly the Rhino host's references (see CandidateCompiler.GrasshopperReferences).
  mkdirSync(join(references, 'gh'), { recursive: true });
  for (const name of ['Grasshopper.dll', 'GH_IO.dll']) stage(join(grasshopper, name), 'gh/' + name);
  stage(join(root, 'AiMoOutput/net8', 'AiMo.Grasshopper.gha'), 'gh/AiMo.Grasshopper.gha');
  // Eto is BSD-3, which asks that the copyright notice travel with the binary. The package carries the
  // text; carry it into the release too, outside `references/` so it never looks like a reference.
  const notice = join(packages, 'rhinocommon', version, 'Eto-LICENSE.txt');
  if (!existsSync(notice)) throw new Error(`RhinoCommon ${version} no longer ships Eto-LICENSE.txt; the release cannot redistribute Eto.dll without its notice.`);
  mkdirSync(join(staging, 'services/compile/third-party'), { recursive: true });
  cpSync(notice, join(staging, 'services/compile/third-party/Eto-LICENSE.txt'));
  return { service: 'services/compile/bin/AiMo.Compile.Service.dll', referenceDirectory: 'services/compile/references', rhinoCommonVersion: version, references: staged };
}
