// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { stitchLandingText, stitchLandingTextByLocale } from './stitch-landing.text.js';
import type { ArtifactRef, Project } from '@aimo/contracts/web';
import { locale, pick, type Locale } from './i18n.js';

/** Everything the home page asks of the application shell. */
export interface StitchUnifiedCallbacks {
  onOpenProject(projectId: string): void;
  onCreateProject(name: string): Promise<void>;
  onStartDesign(intent: string, title: string): Promise<void>;
  onLogout(): void;
  onLogin(): void;
}

export type StartMode = 'design' | 'parametric' | 'analysis';
export type ProjectFilter = 'recent' | 'fav' | 'all';

type Modes = Record<StartMode, { label: string; placeholder: string }>;

const modes = (lang: Locale): Modes => {
  const text = pick(stitchLandingTextByLocale, lang);
  return {
    design: { label: text.designLabel, placeholder: text.designPlaceholder },
    parametric: { label: text.parametricLabel, placeholder: text.parametricPlaceholder },
    analysis: { label: text.analysisLabel, placeholder: text.analysisPlaceholder },
  };
};
export const MODES: Modes = modes(locale);

export interface Starter { mode: StartMode; title: string; description: string; prompt: string }

export const STARTERS: Starter[] = [
  { mode: 'design', title: stitchLandingText.designTitle, description: stitchLandingText.designDescription, prompt: stitchLandingText.designPrompt },
  { mode: 'parametric', title: stitchLandingText.parametricTitle, description: stitchLandingText.parametricDescription, prompt: stitchLandingText.parametricPrompt },
  { mode: 'analysis', title: stitchLandingText.analysisTitle, description: stitchLandingText.analysisDescription, prompt: stitchLandingText.analysisPrompt },
];

/** Builds a readable project title from the first line of a free-form intent. */
export function projectTitle(intent: string, lang: Locale = locale): string {
  const line = intent.trim().split('\n')[0]!.trim();
  return line.length > 24 ? `${line.slice(0, 24)}…` : line || pick(stitchLandingTextByLocale, lang).newDesign;
}

/** The chosen start mode is forwarded to the agent so the toggle changes the request, not only the placeholder. */
export function startIntent(prompt: string, mode: StartMode, lang: Locale = locale): string {
  return `${prompt.trim()}\n\n${pick(stitchLandingTextByLocale, lang).taskType}${modes(lang)[mode].label}`;
}

/** Projects shown for a library filter and search query; "recent" lists the fifteen most recently updated. */
export function visibleProjects(projects: Project[], filter: ProjectFilter, query: string, favorites: ReadonlySet<string>): Project[] {
  const needle = query.trim().toLowerCase();
  const matches = projects.filter(project => (!needle || project.name.toLowerCase().includes(needle)) && (filter !== 'fav' || favorites.has(project.projectId)));
  if (filter !== 'recent') return matches;
  return [...matches].sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0)).slice(0, 15);
}

/** A short relative time for a library row (just now, minutes, hours, days, then a date). */
export function relativeTime(timestamp: string, now = Date.now(), lang: Locale = locale): string {
  const at = Date.parse(timestamp);
  if (!Number.isFinite(at)) return '';
  const seconds = Math.max(0, (now - at) / 1000);
  const text = pick(stitchLandingTextByLocale, lang);
  if (seconds < 60) return text.justNow;
  if (seconds < 3600) { const n = Math.floor(seconds / 60); return text.minutes(n); }
  if (seconds < 86400) { const n = Math.floor(seconds / 3600); return text.hours(n); }
  if (seconds < 7 * 86400) { const n = Math.floor(seconds / 86400); return text.days(n); }
  const date = new Date(at), sameYear = date.getFullYear() === new Date(now).getFullYear();
  return text.date(date, sameYear);
}

/** The preview the backend may attach to a project; older servers omit it. */
export function projectPreviewRef(project: Project): ArtifactRef | undefined {
  const ref = (project as Project & { previewArtifactRef?: ArtifactRef }).previewArtifactRef;
  return ref && typeof ref.artifactId === 'string' && typeof ref.version === 'number' ? ref : undefined;
}

const FAVORITES_KEY = 'aimo_fav_projects';

export function readFavorites(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(FAVORITES_KEY) ?? '[]');
    return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
  } catch { return []; }
}

export function writeFavorites(favorites: Iterable<string>): void {
  try { localStorage.setItem(FAVORITES_KEY, JSON.stringify([...favorites])); } catch { /* favorites stay in memory */ }
}
