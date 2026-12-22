// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs';
import { resolve, join, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { assertContract, canonicalJson } from '@aimo/contracts';
import { parseFrontmatter } from '@earendil-works/pi-coding-agent';
import { renderCloudSkill } from './cloud-skill-content.mjs';

const root = resolve(import.meta.dirname, '..');
const output = resolve(process.argv.slice(2).find(arg => !arg.startsWith('--')) ?? join(root, '.aimo-build', 'skills'));
const names = ['aimo', 'aimo-rhino-executor', 'aimo-gh-executor', 'aimo-gh-composer', 'aimo-design', 'recipe-gh-cluster-refactor', 'recipe-preserve-original'];
const descriptions = {
  'recipe-gh-cluster-refactor': 'Conditional native GH cluster refactor with a verified backup.',
  'recipe-preserve-original': 'Preserve an original GH definition before authorized edits.',
  aimo: 'AiMo routing, runtime capability discovery, target identity and execution evidence.',
  'aimo-rhino-executor': 'Rhino document C# execution through the controlled AiMo execution tools.',
  'aimo-gh-executor': 'Grasshopper component code execution and document interpretation.',
  'aimo-gh-composer': 'Grasshopper controller scaffolding and controlled application.',
  'aimo-design': 'Editable architectural modeling, spatial composition, aesthetic refinement and useful parallel delegation.',
};
const contents = {};
const agentContents = {};
const provenance = [];
for (const name of names) {
  const source = join(root, 'skills', name, 'SKILL.md');
  const original = readFileSync(source, 'utf8');
  const cloudSource = join(root, 'skills', name, 'CLOUD.md');
  const entry = readFileSync(cloudSource, 'utf8');
  const metadata = parseFrontmatter(original).frontmatter;
  if (typeof metadata.digest !== 'string' || !metadata.digest.trim() || Buffer.byteLength(metadata.digest) > 1024) throw new Error('Missing or oversized reviewed digest: ' + name);
  const { content: body, includedSections } = renderCloudSkill(original, entry);
  const path = `${name}/SKILL.md`;
  const content = `---\nname: ${name}\ndescription: ${descriptions[name]}\ndigest: ${JSON.stringify(metadata.digest)}\n${metadata.requires ? 'requires: ' + JSON.stringify(metadata.requires) + '\n' : ''}---\n\n${body}`;
  mkdirSync(join(output, name), { recursive: true });
  writeFileSync(join(output, path), content);
  contents[path] = content;
  const domain = includedSections.length === 0 ? body : renderCloudSkill(original, includedSections.map(section => `<!-- include: ${section} -->`).join('\n\n')).content;
  agentContents[path] = `---\nname: ${name}\ndescription: ${descriptions[name]}\n---\n\n# ${name}\n\nUse the committed host snapshot and read its page files for exact targets and capabilities. Catalog operations default to codemode-only: call aimo.operations.search(query, limit <= 20) inside codemode for typed declarations, then aimo.operations.call(operationId, target, args) with the exact returned target binding and an explicit generation basis. Keep catalogHash and exposureVersion; stale selections fail catalog_reload_required and require searching again after an explicit refresh. aimo_operations searches only opted-in deferred operations and activates their bound wrappers. All paths use aimo_execute admission; no tier performs live discovery. Use aimo_execution for receipts, aimo_scope for scope, and aimo_complete for delivery. Read linked resources as files.\n\n${domain.replace('In the Cloud use `aimo_read_skill` with `name="aimo-design"` and the resource name below; file-based readers can follow the links.', 'Follow the relative links below with read.')}\n`;
  provenance.push({ name, source: relative(root, source), sha256: createHash('sha256').update(original).digest('hex'), cloudSource: relative(root, cloudSource), cloudSha256: createHash('sha256').update(entry).digest('hex'), includedSections });
}
// Hybrid-modeling module methods are separate resources of the same publication: each can be read alone on demand.
const hybridModules = ['index', 'generation', 'decomposition', 'parameterization', 'geometric-fitting', 'program-fitting', 'evaluation', 'integration'].map(name => `hybrid-modeling/${name}`);
const resources = ['intent', 'composition', 'modeling', 'iteration', 'delegation', 'evidence', ...hybridModules].map(name => {
  const relativePath = `aimo-design/references/${name}.md`;
  const source = join(root, 'skills', relativePath); const content = readFileSync(source, 'utf8');
  mkdirSync(join(output, 'aimo-design', 'references', ...name.split('/').slice(0, -1)), { recursive: true });
  writeFileSync(join(output, relativePath), content); contents[relativePath] = content;
  agentContents[relativePath] = content;
  return { skillName: 'aimo-design', name, description: name + ' method reference', relativePath };
});
// Published links are model tool identities, never filesystem paths. Fail closed on every unresolved local Markdown link.
for (const [path, text] of Object.entries(contents)) {
  const skillName = path.split('/')[0];
  contents[path] = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (link, label, target) => {
    if (/^(?:https?:|mailto:|#)/.test(target)) return link;
    const resource = resources.find(r => r.skillName === skillName && (r.name === target || r.relativePath === relative(output, resolve(output, path, '..', target)).split('\\').join('/')));
    if (!resource) throw new Error(`Unresolved published skill resource in ${path}: ${target}`);
    return `${label} (aimo_read_skill name="${skillName}" resource="${resource.name}")`;
  });
  writeFileSync(join(output, path), contents[path]);
}
const base = {
  bundleId: 'aimo-domain-skills',
  version: '0.3.0',
  source: 'AiMo versioned repository skill bundle',
  trustRef: 'aimo-repository-release',
  skills: names.map(name => ({ name, description: descriptions[name], relativePath: `${name}/SKILL.md`, relatedTo: [], runtimeNeeds: name === 'aimo-design' ? ['cloud'] : ['cloud', 'connector', 'host'] })),
  resources,
};
const manifest = assertContract('SkillBundle', { ...base, contentHash: 'sha256:' + createHash('sha256').update(canonicalJson({ ...base, contents })).digest('hex') });
writeFileSync(join(output, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
writeFileSync(join(output, 'provenance.json'), JSON.stringify({ sources: provenance, resources: resources.map(resource => ({ source: 'skills/' + resource.relativePath, sha256: createHash('sha256').update(contents[resource.relativePath]).digest('hex') })), contentHash: manifest.contentHash }, null, 2) + '\n');

const agentSkills = names.map(name => ({ name, description: descriptions[name], relativePath: `${name}/SKILL.md` }));
const formalSpecs = process.argv.includes('--formal-specs');
if (formalSpecs) {
  const sourceRoot = join(root, '.agents', 'skills');
  for (const name of readdirSync(sourceRoot).filter(name => name.startsWith('openspec-')).sort()) {
    const source = join(sourceRoot, name);
    const metadata = parseFrontmatter(readFileSync(join(source, 'SKILL.md'), 'utf8')).frontmatter;
    if (typeof metadata.description !== 'string') throw new Error('Missing OpenSpec skill description: ' + name);
    agentSkills.push({ name, description: metadata.description, relativePath: `${name}/SKILL.md`, formalSpecs: true });
    const collect = (directory, prefix) => {
      for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const path = `${prefix}/${entry.name}`;
        if (entry.isDirectory()) collect(join(directory, entry.name), path);
        else if (entry.isFile()) agentContents[path] = readFileSync(join(directory, entry.name), 'utf8');
        else throw new Error('Unsupported Agent Skills resource: ' + path);
      }
    };
    collect(source, name);
  }
}
const bundleHash = createHash('sha256').update(canonicalJson({ skills: agentSkills, contents: agentContents })).digest('hex');
const agentManifest = {
  schemaVersion: 1, bundleHash,
  skills: agentSkills.map(({ relativePath, ...skill }) => ({ ...skill, path: `/aimo/skills/${bundleHash}/${relativePath}` })),
  resources: Object.keys(agentContents).filter(path => !path.endsWith('/SKILL.md')).sort(),
};
const agentOutput = join(output, 'agent-skills', bundleHash);
for (const [path, content] of Object.entries(agentContents)) {
  const destination = join(agentOutput, path);
  mkdirSync(resolve(destination, '..'), { recursive: true });
  writeFileSync(destination, content);
}
const agentManifestText = JSON.stringify(agentManifest, null, 2) + '\n';
writeFileSync(join(agentOutput, 'manifest.json'), agentManifestText);
writeFileSync(join(output, 'agent-skills', 'manifest.json'), agentManifestText);
console.log(`Published ${names.length} AiMo skills to ${relative(root, output)} (${manifest.contentHash}).`);
