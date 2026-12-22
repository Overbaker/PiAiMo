// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { parameterErrorCopy } from './parameter-error-copy.js';
import { actionErrorCopy } from './error-copy.js';
import { programCardText } from './program-card.text.js';
import { Button } from '../ui/button.js';
import { Slider } from '../ui/slider.js';
import { Switch } from '../ui/switch.js';
import { createElement as h, useEffect, useRef, useState } from 'react';
import { canonicalJson, parseJson, validateProgram } from '@aimo/contracts/web';
import type { Artifact, DownloadTicket, JsonObject, ParameterDefinition, ParameterProgram } from '@aimo/contracts/web';
import { ApiFailure, safeTicketUrl } from '../api.js';
import type { DesignCanvasController } from './controller.js';
import type { ProgramTargetCandidate } from './program-targets.js';

/** Parameters shown on the card itself; the rest live in focus mode. */
export const CARD_PARAMETERS = 5;
const programs = new Map<string, Promise<ParameterProgram>>();
const artifactKey = (artifact: Artifact): string => `${artifact.artifactId}@${artifact.version}`;

/** A version this page just wrote is already known; seeding it avoids reading it back. */
function rememberProgram(artifact: Artifact, program: ParameterProgram): void { programs.set(artifactKey(artifact), Promise.resolve(structuredClone(program))); }

/** Program versions are immutable, so each is read once per page. */
function loadProgram(controller: DesignCanvasController, artifact: Artifact): Promise<ParameterProgram> {
  const key = artifactKey(artifact);
  let program = programs.get(key);
  if (!program) {
    program = (async () => {
      if (artifact.size > 524288) throw new Error(programCardText.tooLarge);
      const ticket = await controller.api.request<DownloadTicket>('createDownloadTicket', { params: { id: artifact.artifactId }, body: { version: artifact.version, purpose: 'preview' } });
      const response = await fetch(safeTicketUrl(ticket.downloadUrl), { credentials: 'same-origin' });
      if (!response.ok) throw new Error(programCardText.readFailed);
      return validateProgram(parseJson(await response.text(), { maxBytes: 524288, maxStringLength: 262144 }));
    })();
    program.catch(() => programs.delete(key));
    programs.set(key, program);
  }
  return program;
}

function ParameterControl({ def, value, disabled, slider: withSlider, change }: { def: ParameterDefinition; value: JsonObject[string] | undefined; disabled: boolean; slider: boolean; change(value: string | number | boolean): void }) {
  const numeric = def.type === 'number' || def.type === 'integer', label = def.label + (def.unit ? programCardText.unit(def.unit) : '');
  // Numbers are edited as text so "1." or "1.0" survive typing; the draft holds a number once one parses.
  const [text, setText] = useState(String(value ?? ''));
  useEffect(() => { if (!numeric || Number(text) !== value) setText(String(value ?? '')); }, [value]);
  const range = numeric ? { min: def.minimum, max: def.maximum, step: def.step ?? (def.type === 'integer' ? 1 : 'any') } : {};
  const input = def.type === 'enum'
    ? h('select', { 'aria-label': def.label, value: String(value ?? ''), disabled, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => change(event.target.value) }, ...(def.options ?? []).map(option => h('option', { key: option, value: option }, option)))
    : def.type === 'boolean'
      ? h(Switch, { 'aria-label': def.label, checked: value === true, disabled, onCheckedChange: (checked: boolean) => change(checked) })
      : h('input', { 'aria-label': def.label, type: numeric ? 'number' : 'text', value: numeric ? text : String(value ?? ''), disabled, ...range,
        onChange: (event: React.ChangeEvent<HTMLInputElement>) => { const raw = event.target.value; if (!numeric) return change(raw); setText(raw); change(raw !== '' && Number.isFinite(Number(raw)) ? Number(raw) : raw); } });
  const slider = withSlider && numeric && def.minimum !== undefined && def.maximum !== undefined ? h(Slider, { className: 'program-slider', 'aria-label': programCardText.slider(def.label), disabled, min: def.minimum, max: def.maximum, step: def.step ?? (def.type === 'integer' ? 1 : .1), value: [Number(value ?? def.minimum)], onValueChange: (next: number[]) => change(next[0]!) }) : null;
  return h('div', { className: 'program-parameter' }, h('label', {}, h('span', {}, label), input), slider);
}

export interface ProgramCardProps { controller: DesignCanvasController; areaId: string; placementId: string; artifact: Artifact; full?: boolean; onExpand?(): void }

/**
 * A parameter program on its card: key parameters, the execution document and "run this version".
 * Edits are kept per card in the controller, so zooming, focus mode and remounts never drop them.
 */
export function ProgramCard({ controller, areaId, placementId, artifact, full = false, onExpand }: ProgramCardProps) {
  const drafts = controller.parameterDraftsFor('program-card'), draftKey = `${placementId}:${artifactKey(artifact)}`;
  // The loaded program is bound to the version it was read from; a card showing another version waits.
  const [loaded, setLoaded] = useState<{ key: string; program: ParameterProgram }>(), [, redraw] = useState(0);
  const [candidates, setCandidates] = useState<ProgramTargetCandidate[]>(), [target, setTarget] = useState('');
  const [busy, setBusy] = useState(false), [status, setStatus] = useState(programCardText.reading), [error, setError] = useState('');
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const readCandidates = (value: ParameterProgram) => controller.programTargets(areaId, value).then(found => {
    if (!live.current) return;
    setCandidates(found);
    setTarget(current => found.some(candidate => canonicalJson(candidate.target) === current) ? current : found.length === 1 ? canonicalJson(found[0]!.target) : '');
  });
  useEffect(() => {
    let current = true;
    setError('');
    void loadProgram(controller, artifact).then(value => {
      if (!current) return;
      setLoaded({ key: artifactKey(artifact), program: value });
      setStatus(drafts.has(draftKey) ? programCardText.modified : programCardText.version(artifact.version));
      return readCandidates(value);
    }).catch(value => { if (current) { setError(value instanceof ApiFailure ? actionErrorCopy(value).line : value instanceof Error ? value.message : programCardText.unavailable); setStatus(''); } });
    return () => { current = false; };
  }, [controller, areaId, draftKey]);
  const program = loaded?.key === artifactKey(artifact) ? loaded.program : undefined;
  if (!program) return h('div', { className: 'program-card is-loading', role: error ? 'alert' : 'status' }, error || status);
  // Values live in the shared draft map, so the card and its focus view always show the same edit.
  const values = drafts.get(draftKey) ?? program.values, edited = drafts.has(draftKey), problems = program.parameters.map(def => parameterErrorCopy(def, values[def.name])).filter(Boolean) as string[];
  const change = (name: string, value: string | number | boolean) => { drafts.set(draftKey, { ...values, [name]: value }); redraw(n => n + 1); setStatus(programCardText.modified); setError(''); };
  const run = async () => {
    const chosen = candidates?.find(candidate => canonicalJson(candidate.target) === target)?.target;
    if (busy || problems.length) return;
    if (!chosen) { setError(programCardText.chooseConfirmed); return; }
    setBusy(true); setError('');
    try {
      const snapshot: ParameterProgram = { ...program, values: structuredClone(values) };
      const version = edited ? await controller.saveProgramVersion(areaId, placementId, artifact, snapshot) : artifact;
      if (edited) {
        rememberProgram(version, snapshot);
        // Only the exact submitted edit is cleared; anything typed since stays as a draft.
        if (canonicalJson(drafts.get(draftKey) ?? null) === canonicalJson(snapshot.values)) drafts.delete(draftKey);
      }
      const identity = canonicalJson([artifactKey(version), chosen]);
      await controller.submitParameterProgram(areaId, version, snapshot, chosen, controller.programRequest(placementId, identity));
      controller.settleProgramRequest(placementId, identity);
      if (live.current) setStatus(programCardText.accepted);
    } catch (value) { if (live.current) setError(value instanceof ApiFailure ? actionErrorCopy(value).line : value instanceof Error ? value.message : programCardText.runIncomplete); }
    finally { if (live.current) setBusy(false); }
  };
  const shown = full ? program.parameters : program.parameters.slice(0, CARD_PARAMETERS);
  return h('div', { className: `program-card ${full ? 'is-full' : ''} nodrag nowheel` },
    h('div', { className: 'program-card-parameters card-detail' }, ...shown.map(def => h(ParameterControl, { key: def.name, def, value: values[def.name], disabled: busy, slider: full, change: value => change(def.name, value) }))),
    !full && onExpand && program.parameters.length > CARD_PARAMETERS && h(Button, { className: 'card-detail', onClick: onExpand }, programCardText.moreParameters(program.parameters.length - CARD_PARAMETERS)),
    h('div', { className: 'program-card-run card-detail' },
      h('select', { 'aria-label': programCardText.executionDocument, value: target, disabled: busy || !candidates, onFocus: () => void readCandidates(program).catch(() => undefined), onChange: (event: React.ChangeEvent<HTMLSelectElement>) => setTarget(event.target.value) },
        h('option', { value: '' }, !candidates ? programCardText.readingDocuments : candidates.length ? programCardText.chooseDocument : programCardText.confirmDocument),
        ...(candidates ?? []).map(candidate => { const key = canonicalJson(candidate.target); return h('option', { key, value: key }, candidate.label); })),
      edited && h(Button, { disabled: busy, onClick: () => { drafts.delete(draftKey); redraw(n => n + 1); setStatus(programCardText.version(artifact.version)); } }, programCardText.undo),
      h(Button, { variant: 'default', disabled: busy || problems.length > 0, onClick: () => void run() }, busy ? programCardText.running : programCardText.runVersion)),
    h('span', { className: 'program-card-status', role: 'status' }, status === programCardText.version(artifact.version) && !full ? '' : status),
    (error || problems.length > 0) && h('p', { className: 'program-card-error', role: 'alert' }, error || problems.join(programCardText.separator)),
  );
}
