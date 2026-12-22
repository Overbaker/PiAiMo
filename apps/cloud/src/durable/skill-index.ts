// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ManagedBundle } from '../records.js';

export function publishedSkillBundle(bundle: ManagedBundle) {
  const bundleHash = bundle.manifest.contentHash.replace(/^sha256:/, '');
  const root = `/aimo/skills/${bundleHash}/`;
  const path = (relative: string) => {
    if (!Object.hasOwn(bundle.contents, relative)) throw new Error(`Skill index path is missing from the published bundle: ${relative}`);
    return root + relative;
  };
  return { bundleHash, skills: bundle.manifest.skills.map(skill => ({
    name: skill.name, description: skill.description, path: path(skill.relativePath),
    resources: (bundle.manifest.resources ?? []).filter(resource => resource.skillName === skill.name)
      .map(resource => ({ name: resource.name, path: path(resource.relativePath) })),
  })) };
}
