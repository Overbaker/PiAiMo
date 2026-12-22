// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/** Explicit section inclusion preserves domain contracts without importing local CLI policy. */
export function renderCloudSkill(source, cloudEntry) {
  const sections = new Map();
  const headings = [...source.matchAll(/^## (.+)\r?$/gm)];
  for (const [index, heading] of headings.entries()) {
    if (sections.has(heading[1])) throw new Error('Duplicate domain skill section: ' + heading[1]);
    sections.set(heading[1], source.slice(heading.index, headings[index + 1]?.index ?? source.length).trim());
  }
  const includedSections = [];
  const content = cloudEntry.replace(/<!-- include: (.+?) -->/g, (_marker, section) => {
    if (!sections.has(section)) throw new Error('Missing domain skill section: ' + section);
    includedSections.push(section);
    return sections.get(section);
  });
  if (/<!-- include:/.test(content)) throw new Error('Invalid domain skill inclusion marker');
  return { content, includedSections };
}
