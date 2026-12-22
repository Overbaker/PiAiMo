// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { CapabilityCatalog, TargetAddress } from '@aimo/contracts';
import { operationMatchesTarget } from '../execution-tools.js';
import { parseFrontmatter } from '@earendil-works/pi-coding-agent';
import type { WorkerSkill, SkillRequirement } from '@aimo/agent-orchestrator/pi';
import type { ManagedBundle } from '../pi.js';
import { bytesHash } from '../store.js';
import type { Skill } from '@earendil-works/pi-coding-agent';
import { SANDBOX_PROJECT_ROOT, type ProjectSandbox } from '../sandbox/contract.js';

type PiSdk = typeof import('@earendil-works/pi-coding-agent');

const SKILLS_DIRECTORY = '.pi/skills';
const MAX_SKILLS = 64;
/** Only the frontmatter (name, description) is needed; agents read the full file with `read` in the sandbox. */
const HEADER_BYTES = 16384;

/**
 * D5: the project's `.pi/skills/**\/SKILL.md` (the official OpenSpec skills), listed through the sandbox so only
 * files inside the project folder are ever read. `find` does not follow symbolic links and `-type f` skips them.
 * Unreadable or malformed files are skipped; a listing failure yields no project skills rather than failing the run.
 */
export async function projectSkills(sdk: PiSdk, sandbox: ProjectSandbox, projectId: string): Promise<Skill[]> {
  const script = `[ -d ${SKILLS_DIRECTORY} ] || exit 0
find ${SKILLS_DIRECTORY} -mindepth 2 -maxdepth 4 -type f -name SKILL.md | LC_ALL=C sort | head -n ${MAX_SKILLS} | while IFS= read -r file; do
  printf '%s\\0' "$file"; head -c ${HEADER_BYTES} -- "$file" | tr -d '\\000'; printf '\\0'
done`;
  let output: Buffer;
  try {
    const result = await sandbox.exec(projectId, ['sh', '-c', script], { timeoutMs: 60_000 });
    if (result.exitCode !== 0) return [];
    output = result.stdout;
  } catch { return []; }
  const fields = output.toString('utf8').split('\0');
  const skills: Skill[] = [];
  const names = new Set<string>();
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const relativePath = fields[index]!; const content = fields[index + 1]!;
    if (!relativePath.startsWith(SKILLS_DIRECTORY + '/') || relativePath.split('/').includes('..')) continue;
    let frontmatter: Record<string, unknown>;
    try { frontmatter = sdk.parseFrontmatter(content).frontmatter; } catch { continue; }
    const directory = relativePath.slice(0, -'/SKILL.md'.length);
    const name = typeof frontmatter.name === 'string' && frontmatter.name.trim() ? frontmatter.name.trim() : directory.split('/').at(-1)!;
    const description = typeof frontmatter.description === 'string' ? frontmatter.description.trim() : '';
    if (!description || names.has(name) || name.length > 128) continue;
    names.add(name);
    const filePath = SANDBOX_PROJECT_ROOT + '/' + relativePath; const baseDir = SANDBOX_PROJECT_ROOT + '/' + directory;
    skills.push({ name, description: description.slice(0, 1024), filePath, baseDir, disableModelInvocation: frontmatter['disable-model-invocation'] === true,
      sourceInfo: sdk.createSyntheticSourceInfo(filePath, { source: 'project', scope: 'project', baseDir }) });
  }
  return skills;
}

/** Metadata stays inside the hash-verified skill text; the public bundle contract need not change. */
export function publishedSkills(bundle: ManagedBundle): WorkerSkill[] {
  return bundle.manifest.skills.map(skill => {
    const content = bundle.contents[skill.relativePath]!;
    const { frontmatter } = parseFrontmatter<Record<string, unknown>>(content);
    const digest = typeof frontmatter.digest === 'string' ? frontmatter.digest : undefined;
    if (digest && Buffer.byteLength(digest) > 1024) throw new Error('Skill digest exceeds 1024 UTF-8 bytes: ' + skill.name);
    const requirements = frontmatter.requires;
    if (requirements !== undefined && (!Array.isArray(requirements) || requirements.some(r => !r || typeof r.name !== 'string' || typeof r.version !== 'string' || typeof r.scope !== 'string'))) throw new Error('Invalid skill requirements: ' + skill.name);
    return { name: skill.name, description: skill.description, content, contentHash: bytesHash(Buffer.from(content)), ...(digest ? { digest } : {}), ...(requirements ? { requires: requirements as SkillRequirement[] } : {}),
      resources: bundle.manifest.resources?.filter(r => r.skillName === skill.name).map(r => ({ name: r.name, content: bundle.contents[r.relativePath]!, contentHash: bytesHash(Buffer.from(bundle.contents[r.relativePath]!)) })) ?? [] };
  });
}

/** Evaluate only this selected target's observed source/scope. Unknown catalogs cannot prove applicability. */
export function skillCatalogForTarget(target: TargetAddress | null | undefined, catalog: CapabilityCatalog | undefined) {
  if (!target || !catalog || catalog.completeness !== 'complete') return undefined;
  return { catalogHash: catalog.catalogHash, operations: catalog.operations.filter(op => operationMatchesTarget(op, target)) };
}
