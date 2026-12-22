// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { assertContract, assertSchema, parseJson } from '@aimo/contracts';
import type { DesignCodePackageBuildReport, DesignModuleVersionRef } from '@aimo/contracts';
import type { Actor } from '../auth.js';
import type { Artifacts } from '../artifacts.js';
import { fail } from '../store.js';
import { CodePackageBuilds, type CSharpBuildProfile } from './code-package-build.js';
import type { DesignModules } from './modules.js';

const text = { type: 'string', minLength: 1, maxLength: 512 };
const hash = { type: 'string', pattern: '^sha256:[a-f0-9]{64}$' };
const fileProperties = { path: { type: 'string', minLength: 1, maxLength: 4096 }, contentHash: hash };
const file = { type: 'object', properties: fileProperties, required: ['path', 'contentHash'], additionalProperties: false };
const profileSchema = {
  type: 'object', additionalProperties: false,
  required: ['id', 'dotnet', 'compiler', 'compilerVersion', 'compilerRuntimeVersion', 'targetFramework', 'environment', 'references'],
  properties: {
    id: text, dotnet: file, compiler: file, compilerVersion: text, compilerRuntimeVersion: { type: 'string', pattern: '^\\d+\\.\\d+\\.\\d+$' }, targetFramework: text,
    environment: { type: 'object', additionalProperties: false, required: ['runtime', 'runtimeVersion', 'plugins'], properties: {
      runtime: text, runtimeVersion: text, plugins: { type: 'array', maxItems: 128, items: { type: 'object', properties: { name: text, version: text }, required: ['name', 'version'], additionalProperties: false } },
    } },
    references: { type: 'array', minItems: 1, maxItems: 512, items: { type: 'object', additionalProperties: false, required: ['path', 'contentHash', 'name', 'version', 'role'], properties: { ...fileProperties, name: text, version: text, role: { type: 'string', enum: ['framework', 'dependency'] } } } },
  },
};

/** Startup only: the path comes from operator environment, never any HTTP request. */
export function readCSharpBuildProfile(path: string | undefined): CSharpBuildProfile | undefined {
  if (path === undefined || path === '') return undefined;
  if (!isAbsolute(path)) throw new Error('AIMO_CSHARP_BUILD_PROFILE_FILE requires an absolute administrator-provisioned path.');
  if (statSync(path).size > 1024 * 1024) throw new Error('C# build profile exceeds the configuration size limit.');
  const value = parseJson<CSharpBuildProfile>(readFileSync(path, 'utf8'), { maxBytes: 1024 * 1024 });
  assertSchema(profileSchema, value);
  assertContract('DesignModuleEnvironment', value.environment);
  return value;
}

/** Strict request validation remains at CloudHttp; this adapter also validates direct callers. */
export class CodePackageBuildHttp {
  private readonly builds?: CodePackageBuilds;
  constructor(private readonly modules: DesignModules, private readonly artifacts: Artifacts, profile?: CSharpBuildProfile) {
    if (profile) this.builds = new CodePackageBuilds(modules, artifacts, profile);
  }

  async build(actor: Actor, ref: DesignModuleVersionRef, body: unknown): Promise<DesignCodePackageBuildReport> {
    assertContract('DesignCodePackageBuildRequest', body);
    this.modules.read(actor, ref);
    if (!this.builds) fail(503, 'build_adapter_unavailable', 'capability', 'No administrator-provisioned C# build profile is configured.');
    const { report } = await this.builds.build(actor, ref);
    // This endpoint exposes compile evidence; a host adapter must separately retain/transfer PE bytes.
    return assertContract<DesignCodePackageBuildReport>('DesignCodePackageBuildReport', report);
  }

  read(actor: Actor, buildId: string): DesignCodePackageBuildReport {
    const report = this.artifacts.store.require<DesignCodePackageBuildReport>('design_code_package_build', buildId);
    this.modules.read(actor, report.moduleRef);
    // Historical evidence stays available even after a compiler profile is removed.
    return assertContract<DesignCodePackageBuildReport>('DesignCodePackageBuildReport', structuredClone(report));
  }
}
