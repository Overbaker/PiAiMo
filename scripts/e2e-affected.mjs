// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Picks the Playwright specs affected by the current change and runs them through e2e-shards.
// Changed paths = committed diff against the merge base with --base (default origin/aimoaskill)
// plus staged, unstaged and untracked files. Unmapped runtime paths fall back to the full suite,
// so the merge/release gate stays `npm run test:e2e:shards`.
// usage: node scripts/e2e-affected.mjs [--base REF] [--dry-run | --list] [--shards N]
// --list prints only the selected spec files, one per line (`*` = full suite, nothing = no spec), for remote runners.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const e2e = join(root, 'tests/e2e');
const ALL = '*';
// Always run with any runtime change: the main canvas journeys and the shell.
const CORE = ['design-canvas', 'design-canvas-shell'];

// Paths that never reach the browser-test server or bundle.
const IGNORED = [
  /(^|\/)test\//, /\.md$/, /^(docs|openspec|deploy|clients|tools|bench|tmp|skills|services|TestData|TestSupport)\//,
  /^AiMo(?!\.FolderAccess\/)[.\w]*\//, /^\.(claude|agents|context|gitnexus|review)\//, /^scripts\/(?!e2e-)/, /^apps\/web\/playwright\.durable/,
];

// [path pattern, spec names (without .spec.ts); ALL = full suite]. Every matching rule contributes.
export const RULES = [
  [/design-canvas\/(?:project-folder-access|agent-execution-scope)|apps\/(?:cloud|connector)\/src\/(?:project-folder|folder-authorization|local-agent)|packages\/contracts\/protocol\/|^AiMo\.FolderAccess\//, ['project-folder-authorization', 'local-agent-scope', 'task-delivery-profile', 'interface-language-en']],
  [/apps\/cloud\/src\/(?:canvas\/fast-planner|design-verification\/evidence-snapshot)|packages\/ext-aimo-workers\/src\/handoff/, ['design-canvas-ai-edit', 'design-verification', 'durable-worker-models']],
  [/design-canvas\/worker-model|apps\/cloud\/src\/durable\/worker-models|packages\/(?:durable-host|ext-aimo-workers|host-api)\/src\/(?:models|workers)/, ['durable-worker-models']],
  [/^apps\/web\/src\/ui\/account-usage|^apps\/cloud\/src\/account-usage/, ['account-usage']],
  [/design-canvas\/(?:host-capture|clipboard-capture)|apps\/cloud\/src\/capture-inbox/, ['design-canvas-host-capture', 'design-canvas-clipboard-capture']],
  [/design-canvas\/object-marks/, ['design-canvas-view-capture', 'design-canvas-tools', 'design-canvas-host-capture']],
  [/design-canvas\/ifc-(tags|integration)|apps\/cloud\/src\/ifc\//, ['design-canvas-ifc-tags']],
  [/^(playwright\.config\.ts|package(-lock)?\.json|tsconfig\.base\.json|scripts\/e2e-)/, [ALL]],
  [/^apps\/web\/(public\/|index\.html|vite|package\.json)/, [ALL]],
  [/^apps\/web\/src\/(app|app-root|api|events|i18n|dom|auth-flow|board-model|composer-state)\.ts$/, [ALL]],
  [/^apps\/web\/src\/design-canvas\/(root|controller|icons|selection|keyboard-shortcuts|context-menu|status-bar)\.ts$/, [ALL]],
  [/^apps\/cloud\/src\/(http|store|auth|main|records|gateway)\.ts$/, [ALL]],
  [/^packages\/contracts\/(src|protocol|scripts)\//, [ALL]],

  [/design-canvas\/(annotation-|canvas-tools|tool-rail|sketch-pad|canvas-note|image-point)/, ['design-canvas-tools']],
  [/design-canvas\/(canvas-history|state-patch|stable-data)/, ['design-canvas-history']],
  [/design-canvas\/card-size/, ['design-canvas-card-size']],
  [/design-canvas\/(continuation|task-|conversation-|dialogue-dock|execution-notices|error-copy)/, ['design-canvas-continuation', 'durable-conversation']],
  [/design-canvas\/(document-|native-)/, ['design-canvas-documents']],
  [/design-canvas\/hybrid-result/, ['design-canvas-hybrid-result']],
  [/design-canvas\/(model-generation|worker-model)/, ['design-canvas-model-generation']],
  [/design-canvas\/(model-representations|model-view|card-model-preview|scene-renderer|artifact-viewer)/, ['design-canvas-representations']],
  [/design-canvas\/(layout|row-layout|task-outputs|attention|ownership)\.ts|canvas\/task-areas\.ts/, ['design-canvas-row-collision']],
  [/design-canvas\/(layout|auto-layout|code-source|module-source|module-picker|flow-surface|group-|container-nodes|focus-mode)/, ['design-canvas-source-layout', 'design-canvas-performance']],
  [/design-canvas\/(.*reference|upload-|.*relation|lineage-links|link-focus|intent-)/, ['design-canvas-stacked-references']],
  [/design-canvas\/(target-recovery|dock-target|task-recovery|project-runtime)/, ['design-canvas-target-recovery']],
  [/design-canvas\/view-capture/, ['design-canvas-view-capture']],
  [/design-canvas\/(visual-|compare-results)/, ['design-canvas-visual-artifacts']],
  [/design-canvas\/(workflow-freeze|frozen-workspace)/, ['design-canvas-workflow-freeze-run']],
  [/design-canvas\/(workflow-run|run-status|run-events|live-refresh)/, ['design-canvas-workflow-runs', 'design-canvas-workflow-rerun-redefine']],
  [/design-canvas\/(workflow-(editor|launch|location|search)|stage-strip)/, ['design-canvas-workflow', 'design-canvas-workflow-rerun-redefine']],
  [/design-canvas\/workflow-validation/, ['workflow-validation']],
  [/design-canvas\/(instance-parameters|program-|marked-inputs)/, ['design-canvas-properties', 'design-canvas-d10', 'design-canvas-d10-iterations']],
  [/design-canvas\/library-drawer|^apps\/web\/src\/experience-libraries/, ['experience-libraries']],
  [/^apps\/web\/src\/local-drafts\//, ['local-draft-attachments', 'local-draft-baseline']],
  [/^apps\/web\/src\/(glb-viewer|meshopt|model-camera|canvas-view)/, ['design-canvas-representations', 'design-canvas-hybrid-result']],
  [/^apps\/web\/src\/(pdf-preview|artifact-pre|source-editor)/, ['design-canvas-documents', 'design-canvas-visual-artifacts']],

  [/^(packages\/ext-aimo-design-workflows\/|apps\/cloud\/src\/(design-workflows\/|workflow-|visual-workflow|parameter-programs|program-session))/, ['design-canvas-workflow', 'design-canvas-workflow-runs', 'design-canvas-workflow-freeze-run', 'design-canvas-workflow-rerun-redefine', 'design-canvas-d10', 'design-canvas-d10-journeys', 'design-canvas-d10-iterations', 'workflow-validation']],
  [/^(apps\/cloud\/src\/(durable\/|sessions|pi\.ts|transcript|fork-transcripts|task-|continuation|execution-|unknown-reconcile)|packages\/(durable-host|ext-aimo-core|ext-aimo-workers|ext-aimo-advisory-sidecar|host-api|agent-orchestrator)\/)/, ['durable-conversation', 'design-canvas-continuation', 'design-canvas-target-recovery']],
  [/^(apps\/cloud\/src\/hybrid-modeling\/|packages\/hybrid-modeling\/)/, ['design-canvas-hybrid-result', 'design-canvas-model-generation']],
  [/^(apps\/cloud\/src\/(experience|knowledge|learning)\/|packages\/(experience-memory|ext-aimo-experience|ext-aimo-knowledge)\/)/, ['experience-libraries']],
  [/^apps\/cloud\/src\/(local-transfers|device-)/, ['local-draft-attachments', 'local-draft-baseline']],
  [/^apps\/cloud\/src\/(canvas\/|artifact|document-save|project-preview|working-set)/, ['design-canvas-documents', 'design-canvas-visual-artifacts', 'design-canvas-view-capture']],
];

/** @returns {{ specs: string[] | '*', reasons: string[] }} specs are names without .spec.ts */
export function selectSpecs(paths, specNames, helperUsers) {
  const selected = new Set(), reasons = [];
  const add = (path, names) => { for (const name of names) selected.add(name); reasons.push(`${path} -> ${names.join(', ')}`); };
  for (const path of paths) {
    const e2eFile = /^tests\/e2e\/([^/]+)\.ts$/.exec(path)?.[1];
    if (e2eFile?.endsWith('.spec')) { add(path, [e2eFile.slice(0, -5)]); continue; }
    if (e2eFile) { add(path, helperUsers[e2eFile]?.length ? helperUsers[e2eFile] : [ALL]); continue; }
    if (path.startsWith('tests/e2e/')) { add(path, [ALL]); continue; }
    if (IGNORED.some(pattern => pattern.test(path))) continue;
    const hits = RULES.filter(([pattern]) => pattern.test(path)).flatMap(([, names]) => names);
    const runtime = /^(apps|packages)\/[^/]+\/src\//.test(path);
    if (hits.length) add(path, [...hits, ...CORE]);
    else add(path, runtime ? CORE : [ALL]);
  }
  if (selected.has(ALL)) return { specs: ALL, reasons };
  return { specs: [...selected].filter(name => specNames.includes(name)).sort(), reasons };
}

function changedPaths(base) {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);
  const mergeBase = git('merge-base', base, 'HEAD')[0];
  return [...new Set([
    ...git('diff', '--name-only', mergeBase),
    ...git('ls-files', '--others', '--exclude-standard'),
  ])];
}

function helperUsersOf(specFiles) {
  const users = {};
  for (const file of specFiles) {
    for (const [, helper] of readFileSync(join(e2e, file), 'utf8').matchAll(/from '\.\/([\w-]+)\.js'/g)) {
      (users[helper] ??= []).push(basename(file, '.spec.ts'));
    }
  }
  return users;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const option = name => { const at = args.indexOf(name); return at >= 0 ? args.splice(at, 2)[1] : undefined; };
  const base = option('--base') ?? 'origin/aimoaskill';
  const dryRun = args.includes('--dry-run'), list = args.includes('--list');
  const specFiles = readdirSync(e2e).filter(file => file.endsWith('.spec.ts'));
  const { specs, reasons } = selectSpecs(changedPaths(base), specFiles.map(file => basename(file, '.spec.ts')), helperUsersOf(specFiles));
  if (list) { console.log(specs === ALL ? ALL : specs.map(name => `tests/e2e/${name}.spec.ts`).join('\n')); process.exit(0); }
  for (const reason of reasons) console.log(`  ${reason}`);
  if (specs !== ALL && specs.length === 0) { console.log('No change reaches the browser suite; nothing to run.'); process.exit(0); }
  console.log(specs === ALL ? 'Selected: full suite.' : `Selected ${specs.length} spec(s): ${specs.join(' ')}`);
  if (dryRun) process.exit(0);
  const files = specs === ALL ? [] : specs.map(name => `tests/e2e/${name}.spec.ts`);
  const passThrough = args.filter(arg => arg !== '--dry-run' && arg !== '--list');
  const result = spawnSync(process.execPath, [join(root, 'scripts/e2e-shards.mjs'), ...passThrough, ...files], { cwd: root, stdio: 'inherit' });
  process.exit(result.status ?? 1);
}
