// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { experienceLibrariesTextByLocale } from './experience-libraries.text.js';
import type { ExperienceEntrySummary, ExperienceLibrary, Run } from '@aimo/contracts/web';
import { pick, type Locale } from './i18n.js';

/** Display helpers of the experience libraries (home page Libraries section, task card recall line); no React here. */
export const EVIDENCE_TEXT = { zh: experienceLibrariesTextByLocale.zh.evidence, en: experienceLibrariesTextByLocale.en.evidence };
export const STATE_TEXT = { zh: experienceLibrariesTextByLocale.zh.state, en: experienceLibrariesTextByLocale.en.state };
export const KIND_TEXT = { zh: experienceLibrariesTextByLocale.zh.kind, en: experienceLibrariesTextByLocale.en.kind };
export const evidenceLabel = (level: ExperienceEntrySummary['evidenceLevel'], lang?: Locale): string => pick(EVIDENCE_TEXT, lang)[level];
export const stateLabel = (state: ExperienceEntrySummary['state'], lang?: Locale): string => pick(STATE_TEXT, lang)[state];
export const kindLabel = (kind: ExperienceEntrySummary['kind'], lang?: Locale): string => pick(KIND_TEXT, lang)[kind];

/** The shared library first, then project libraries by most recent update, then by name. */
export function orderLibraries(libraries: ExperienceLibrary[]): ExperienceLibrary[] {
  return [...libraries].sort((a, b) => Number(b.kind === 'shared') - Number(a.kind === 'shared') || (Date.parse(b.updatedAt ?? '') || 0) - (Date.parse(a.updatedAt ?? '') || 0) || a.name.localeCompare(b.name));
}

/** Client-side narrowing of an entry list by a search string (the service already searched; this keeps typing responsive). */
export function filterEntries(entries: ExperienceEntrySummary[], query: string): ExperienceEntrySummary[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return entries;
  return entries.filter(entry => (entry.title + ' ' + entry.summary).toLowerCase().includes(needle));
}

/** What a task card says about the experience its run recalled; nothing when it recalled nothing. */
export function recallSummary(run: Pick<Run, 'experienceRecall'>, titles: ReadonlyMap<string, string> = new Map(), lang?: Locale): { label: string; title: string } | undefined {
  const entries = run.experienceRecall?.entries ?? [];
  if (!entries.length) return undefined;
  const names = entries.map(entry => titles.get(entry.entryId) ?? `${entry.libraryId === 'shared' ? pick(experienceLibrariesTextByLocale, lang).shared : pick(experienceLibrariesTextByLocale, lang).project} · ${entry.entryId.slice(0, 8)} r${entry.revision} · ${evidenceLabel(entry.evidenceLevel, lang)}`);
  return { label: pick(experienceLibrariesTextByLocale, lang).recall(entries.length), title: names.join('\n') };
}
