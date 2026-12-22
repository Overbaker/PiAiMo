// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
export interface PublishedSkill {
  name: string;
  description: string;
  path: string;
  formalSpecs?: boolean;
  resources?: { name: string; path: string }[];
}

export interface PublishedSkillBundle {
  bundleHash: string;
  skills: PublishedSkill[];
}

export function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function skillIndex(bundle: PublishedSkillBundle | undefined, formalSpecs: boolean): PublishedSkill[] {
  if (!bundle || !/^[a-f0-9]{64}$/.test(bundle.bundleHash)) return [];
  const root = `/aimo/skills/${bundle.bundleHash}/`;
  return bundle.skills.filter(skill => {
    const specSkill = skill.formalSpecs === true || /^openspec(?:-|$)/i.test(skill.name);
    const relative = skill.path.slice(root.length);
    return (formalSpecs || !specSkill) && skill.path.startsWith(root) &&
      relative.endsWith('/SKILL.md') && !relative.split('/').some(part => part === '..' || part === '.' || part === '') &&
      !/[\\\u0000]/.test(relative);
  }).map(skill => ({ ...skill, ...(skill.resources ? { resources: skill.resources.filter(resource => {
    const relative = resource.path.slice(root.length);
    return resource.path.startsWith(root) && relative.startsWith(`${skill.name}/`)
      && !relative.split('/').some(part => part === '..' || part === '.' || part === '') && !/[\\\u0000]/.test(relative);
  }).map(resource => ({ ...resource })) } : {}) })).sort((left, right) => compareText(left.name, right.name) || compareText(left.path, right.path));
}
