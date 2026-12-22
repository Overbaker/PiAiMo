// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { execFile } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { assertContract } from '@aimo/contracts';
import type { DesignCodePackageBuildReport, DesignModuleEnvironment, DesignModuleVersionRef } from '@aimo/contracts';
import type { Actor } from '../auth.js';
import type { Artifacts } from '../artifacts.js';
import { bytesHash, digest, fail, id, now } from '../store.js';
import { DesignModules, packagePath } from './modules.js';

const execute = promisify(execFile);
/** Operator-provisioned files, never manifest paths, downloads, NuGet IDs or client compiler flags. */
export interface CSharpBuildFile { path: string; contentHash: string }
export interface CSharpBuildReference extends CSharpBuildFile { name: string; version: string; role: 'framework' | 'dependency' }
export interface CSharpBuildProfile {
  id: string;
  dotnet: CSharpBuildFile;
  compiler: CSharpBuildFile;
  compilerVersion: string;
  compilerRuntimeVersion: string;
  targetFramework: string;
  environment: DesignModuleEnvironment;
  references: CSharpBuildReference[];
}
export type CodePackageBuildReport = DesignCodePackageBuildReport;

/** Compile-only service. A successful report is never an executor registration or host write receipt. */
export class CodePackageBuilds {
  private readonly profile: CSharpBuildProfile;
  private building = false;

  constructor(private readonly modules: DesignModules, private readonly artifacts: Artifacts, profile: CSharpBuildProfile) {
    this.profile = structuredClone(profile);
    if (!profile.id || !profile.compilerVersion || !/^\d+\.\d+\.\d+$/.test(profile.compilerRuntimeVersion) || !profile.targetFramework || !profile.references.length || profile.references.length > 512) {
      fail(400, 'build_profile_invalid', 'validation', 'A pinned compiler and explicit reference set are required.');
    }
    const names = new Set<string>();
    for (const file of [profile.dotnet, profile.compiler, ...profile.references]) {
      if (!isAbsolute(file.path) || !/^sha256:[a-f0-9]{64}$/.test(file.contentHash)) fail(400, 'build_profile_invalid', 'validation', 'Build files require absolute operator paths and exact hashes.');
    }
    for (const reference of profile.references) {
      const name = reference.name.toLowerCase();
      if (!name || !reference.version || !['framework', 'dependency'].includes(reference.role) || names.has(name)) fail(400, 'build_profile_invalid', 'validation', 'Reference identities must be unique and versioned.');
      names.add(name);
    }
  }

  read(actor: Actor, buildId: string): CodePackageBuildReport {
    const report = this.artifacts.store.require<CodePackageBuildReport>('design_code_package_build', buildId);
    this.modules.read(actor, report.moduleRef);
    return structuredClone(report);
  }

  /** Returns emitted PE bytes for a future supported host adapter; never loads or executes them. */
  async build(actor: Actor, moduleRef: DesignModuleVersionRef): Promise<{ report: CodePackageBuildReport; assembly?: Buffer }> {
    const module = this.modules.verifySources(actor, moduleRef), manifest = module.manifest, profile = this.profile;
    if (manifest.kind !== 'code_package' || manifest.files.some(file => !/\.cs$/i.test(file.path))) fail(409, 'build_language_unsupported', 'capability', 'This adapter accepts C# source files only; project files and scripts are not executed.');
    if (manifest.environment.runtime !== profile.environment.runtime || manifest.environment.runtimeVersion !== profile.environment.runtimeVersion) fail(409, 'build_environment_mismatch', 'capability', 'Package runtime differs from the provisioned build target.');
    for (const required of manifest.environment.plugins) {
      if (!profile.environment.plugins.some(plugin => plugin.name === required.name && plugin.version === required.version) || !profile.references.some(reference => reference.role === 'dependency' && reference.name === required.name && reference.version === required.version)) {
        fail(409, 'build_dependency_unavailable', 'capability', 'An exact package dependency is absent from the provisioned reference set.');
      }
    }
    if (this.building) fail(409, 'build_busy', 'busy', 'The bounded package compiler is busy.');
    this.building = true;
    let directory: string | undefined;
    try {
      // Snapshot each trusted reference before launching; compilation cannot race a replaced DLL.
      const selectedReferences = profile.references.filter(reference => reference.role === 'framework' || manifest.environment.plugins.some(required => required.name === reference.name && required.version === reference.version));
      const referenceBytes = selectedReferences.map(reference => this.pinnedFile(reference));
      this.pinnedFile(profile.dotnet); this.pinnedFile(profile.compiler);
      directory = mkdtempSync(join(tmpdir(), 'aimo-code-package-'));
      const runtimeArgs = ['exec', '--fx-version', profile.compilerRuntimeVersion, profile.compiler.path];
      const options = { cwd: directory, timeout: 30_000, maxBuffer: 1024 * 1024, windowsHide: true, env: { ...process.env, DOTNET_ROLL_FORWARD: 'Disable', DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1' } };
      let version: string;
      try { version = (await execute(profile.dotnet.path, [...runtimeArgs, '-version'], options)).stdout.trim(); }
      catch { fail(409, 'build_compiler_unavailable', 'capability', 'The pinned compiler runtime could not start.'); }
      if (version !== profile.compilerVersion) fail(409, 'build_compiler_mismatch', 'capability', 'Observed compiler version differs from the pinned profile.');
      const sources: Array<CodePackageBuildReport['sources'][number]> = [];
      const sourcePaths: string[] = [];
      for (const file of manifest.files) {
        const artifact = this.modules.verifyArtifact(actor, module.projectId, file.artifactRef);
        const bytes = readFileSync(this.artifacts.path(file.artifactRef));
        if (bytesHash(bytes) !== artifact.contentHash) fail(409, 'module_source_changed', 'conflict', 'Source changed while preparing compilation.');
        const path = join(directory, 'src', packagePath(file.path));
        mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 });
        sourcePaths.push(path); sources.push({ ...file, contentHash: artifact.contentHash });
      }
      const references = selectedReferences.map(({ name, version: refVersion, contentHash }, index) => {
        const path = join(directory!, `reference-${index}.dll`); writeFileSync(path, referenceBytes[index]!, { flag: 'wx', mode: 0o600 });
        return { path, name, version: refVersion, contentHash };
      });
      const output = join(directory, 'package.dll');
      const args = [...runtimeArgs, '-noconfig', '-nostdlib+', '-target:library', '-langversion:12', '-deterministic+', '-unsafe-', '-nologo', '-utf8output', `-pathmap:${directory}=/package`, `-out:${output}`, ...references.map(reference => `-reference:${reference.path}`), ...sourcePaths];
      let diagnostics = '', exitCode: number | null = 0, failure: CodePackageBuildReport['failure'];
      try { const result = await execute(profile.dotnet.path, args, options); diagnostics = result.stdout + result.stderr; }
      catch (error) {
        const result = error as { stdout?: string; stderr?: string; code?: unknown; killed?: boolean; signal?: unknown };
        diagnostics = (result.stdout ?? '') + (result.stderr ?? '');
        exitCode = typeof result.code === 'number' ? result.code : null;
        failure = exitCode !== null && !result.killed && !result.signal ? 'compiler_diagnostics' : 'compiler_process_failed';
      }
      // Re-check access after the asynchronous compiler: revocation cannot expose emitted bytes.
      this.modules.verifySources(actor, moduleRef);
      let assembly: Buffer | undefined;
      if (!failure) {
        assembly = readFileSync(output);
        if (assembly.length > 16 * 1024 * 1024) fail(413, 'build_output_too_large', 'validation', 'Emitted package exceeds the supported assembly budget.');
      }
      const referenceEvidence = references.map(({ path: _path, ...reference }) => reference);
      const report = assertContract<CodePackageBuildReport>('DesignCodePackageBuildReport', {
        buildId: id(), moduleRef: structuredClone(moduleRef), moduleContentHash: module.contentHash, projectId: module.projectId,
        status: failure ? 'failed' : 'compiled', executionVerified: false, entry: manifest.entry, sources,
        profileId: profile.id, profileHash: digest(profile), environment: structuredClone(profile.environment),
        compiler: { version, runtimeVersion: profile.compilerRuntimeVersion, contentHash: profile.compiler.contentHash, dotnetHash: profile.dotnet.contentHash, targetFramework: profile.targetFramework },
        references: referenceEvidence, referenceSetHash: digest(referenceEvidence),
        diagnostics: diagnostics.split(directory).join('/package'), exitCode, ...(failure ? { failure } : {}),
        ...(assembly ? { assembly: { contentHash: bytesHash(assembly), size: assembly.length } } : {}), createdAt: now(),
      });
      this.artifacts.store.put('design_code_package_build', report.buildId, report);
      return { report: structuredClone(report), ...(assembly ? { assembly } : {}) };
    } finally {
      if (directory) rmSync(directory, { recursive: true, force: true });
      this.building = false;
    }
  }

  private pinnedFile(file: CSharpBuildFile): Buffer {
    let bytes: Buffer;
    try { bytes = readFileSync(file.path); }
    catch { fail(409, 'build_reference_unavailable', 'capability', 'A provisioned compiler/reference file is unavailable.'); }
    if (bytesHash(bytes) !== file.contentHash) fail(409, 'build_reference_changed', 'conflict', 'A compiler/reference file no longer matches the pinned profile.');
    return bytes;
  }
}
