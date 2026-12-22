// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { errorMessage } from './error-copy.js';
import { intentLinkEditorText } from './intent-link-editor.text.js';
import type { SketchReference } from '../local-drafts/store.js';
import { createElement as h, useEffect, useRef, useState } from 'react';
import type { ArtifactRef, DesignIntentPurpose } from '@aimo/contracts/web';
import { SketchPad, type SketchRegion, type SketchRotation } from './sketch-pad.js';
import { Popover, PopoverAnchor, PopoverContent } from '../ui/popover.js';
import { Button } from '../ui/button.js';
import { intentPurposes } from './intent-links.js';

export interface IntentLinkEditorProps {
  x: number; y: number;
  title: string;
  purpose: DesignIntentPurpose;
  note?: string;
  /** What the decision gate suggested, shown above the choices. */
  suggestion?: string;
  /** Present on a stale link: the cards its update affects. */
  stale?: { affected: string[] };
  /** Drawing a sketch over the source card's image; the result is attached when the link is saved. */
  sketch?: { current?: SketchReference; background?(): Promise<string | undefined>; rotation?: SketchRotation; upload(image: Blob): Promise<SketchReference>; preview(ref: SketchReference): Promise<string> };
  /** The sketch is null when the person removed it, undefined when sketches are not offered; `region` is where a sketch drawn now marks the source. */
  save(purpose: DesignIntentPurpose, note: string, sketch?: SketchReference | null, region?: SketchRegion): Promise<void>;
  remove?(): Promise<void>;
  regenerate?(): void;
  close(): void;
}

const staleText = (affected: string[]): string => affected.length
  ? intentLinkEditorText.affected(affected.length, affected.slice(0, 3), affected.length > 3 ? '…' : '')
  : intentLinkEditorText.upstreamUpdated;

/** Edits one link's purpose and note in place; saving confirms it. Closing without saving changes nothing. */
export function IntentLinkEditor({ x, y, title, purpose: initialPurpose, note: initialNote = '', suggestion, stale, sketch, save, remove, regenerate, close }: IntentLinkEditorProps) {
  const opener = useRef(document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : undefined);
  const [purpose, setPurpose] = useState(initialPurpose), [note, setNote] = useState(initialNote), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [sketchRef, setSketchRef] = useState(sketch?.current), [sketchUrl, setSketchUrl] = useState<string>(), [sketching, setSketching] = useState(false);
  const [sketchRegion, setSketchRegion] = useState<SketchRegion>();
  useEffect(() => {
    let live = true; setSketchUrl(undefined);
    if (sketchRef && sketch) void sketch.preview(sketchRef).then(url => { if (live) setSketchUrl(url); }, () => undefined);
    return () => { live = false; };
  }, [JSON.stringify(sketchRef)]);
  const confirm = () => run(() => save(purpose, note, sketch ? sketchRef ?? null : undefined, sketchRef ? sketchRegion : undefined));
  const run = (work: () => Promise<void>) => { setBusy(true); setError(''); void work().then(close, value => { setError(value instanceof Error ? errorMessage(value) : intentLinkEditorText.saveFailed); setBusy(false); }); };
  if (sketching && sketch) return h(SketchPad, {
    title: intentLinkEditorText.sketchTitle(title), ...(sketch.background ? { background: sketch.background } : {}), ...(sketch.rotation ? { rotation: sketch.rotation } : {}),
    save: async (image: Blob, marks: { region?: SketchRegion }) => { setSketchRef(await sketch.upload(image)); setSketchRegion(marks.region); },
    close: () => setSketching(false),
  });
  return h(Popover, { open: true, onOpenChange: (open: boolean) => { if (!open) close(); } },
    h(PopoverAnchor, { asChild: true }, h('span', { 'aria-hidden': true, style: { position: 'fixed', left: x, top: y, width: 0, height: 0 } })),
    h(PopoverContent, { 'aria-label': title, className: 'intent-link-editor', side: 'bottom', align: 'center', onCloseAutoFocus: (event: Event) => { event.preventDefault(); if (opener.current?.isConnected) opener.current.focus({ preventScroll: true }); } },
      h('strong', { className: 'intent-link-editor-title' }, title),
      suggestion && h('p', { className: 'intent-link-editor-suggestion', role: 'note' }, suggestion),
      stale && h('p', { className: 'intent-link-editor-stale', role: 'note' }, staleText(stale.affected)),
      h('div', { className: 'intent-link-purposes', role: 'group', 'aria-label': intentLinkEditorText.purpose },
        ...intentPurposes.map(option => h(Button, { key: option.value, 'aria-pressed': purpose === option.value, title: option.hint, variant: purpose === option.value ? 'default' : 'outline', disabled: busy, onClick: () => setPurpose(option.value) }, option.label))),
      h('textarea', { className: 'intent-link-note', 'aria-label': intentLinkEditorText.note, onKeyDown: (event: React.KeyboardEvent) => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !busy && !(purpose === 'unspecified' && !note.trim())) { event.preventDefault(); confirm(); } }, placeholder: purpose === 'unspecified' ? intentLinkEditorText.purposePlaceholder : intentLinkEditorText.notePlaceholder, maxLength: 2000, rows: 2, value: note, disabled: busy, onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => setNote(event.target.value) }),
      sketch && h('div', { className: 'intent-link-sketch' },
        sketchUrl && h('img', { src: sketchUrl, alt: intentLinkEditorText.sketchNote, className: 'intent-link-sketch-preview' }),
        h(Button, { disabled: busy, onClick: () => setSketching(true) }, sketchRef ? intentLinkEditorText.redraw : intentLinkEditorText.draw),
        sketchRef && h(Button, { variant: 'ghost', disabled: busy, onClick: () => { setSketchRef(undefined); setSketchRegion(undefined); } }, intentLinkEditorText.removeSketch)),
      error && h('p', { className: 'intent-link-editor-error', role: 'alert' }, error),
      h('div', { className: 'intent-link-editor-actions' },
        remove && h(Button, { variant: 'ghost', disabled: busy, onClick: () => run(remove) }, intentLinkEditorText.disconnect),
        h(Button, { disabled: busy, onClick: close }, intentLinkEditorText.cancel),
        stale && regenerate && h(Button, { disabled: busy, onClick: () => { regenerate(); close(); } }, intentLinkEditorText.regenerate),
        h(Button, { variant: 'default', disabled: busy || purpose === 'unspecified' && !note.trim(), onClick: confirm }, stale ? intentLinkEditorText.confirmVersion : intentLinkEditorText.confirm))));
}
