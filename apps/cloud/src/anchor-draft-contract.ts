// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ArtifactRef } from '@aimo/contracts';
import { canonicalAnchorJson, constraintAnchor, type AnchorAuthor } from './anchor-entities.js';

/** Syntax-only author for the native publisher, which stamps its own actual run/call/time after validation. */
export const anchorDraftPlaceholderAuthor = (): Extract<AnchorAuthor, { kind: 'agent' }> => ({
  kind: 'agent', runId: 'server-stamps-run', toolCallId: 'server-stamps-call', at: '1970-01-01T00:00:00.000Z',
});

/** One product contract for ordinary brief drafting and closed worker batches; contains no proposed design values. */
export function anchorDraftContract(source: ArtifactRef, author = anchorDraftPlaceholderAuthor()) {
  const ref = { kind: 'artifact' as const, artifactRef: source, locator: '/requirements/<index>/text' };
  // Derive the complete entity fields, source/asset nesting and unverified defaults
  // from the same constructor the native constraint path uses. Semantic fields
  // below are explicitly unresolved; this is a template, not a submitted anchor.
  const native = constraintAnchor({ name: '<requirement.title>', kind: 'intent', target: { type: 'artifact.whole', artifactRef: source },
    constraint: { text: '<condition from requirement>' } }, ref,
  { anchorId: '<requirement.anchorId>', author, parentAnchorRef: null, observedAt: author.at });
  return {
    anchorTemplate: { ...native, kind: '<choose kind from targetForms>', target: '<matching target object; preserve requirement.target when supplied>',
      constraint: '<numericConstraint or intentConstraint object below>', parentAnchorRef: '<copy exact requirement.parentAnchorRef, object or null>' },
    numericConstraint: { operator: '<eq|ne|lt|lte|gt|gte|between>', value: '<condition value from requirement; number, boolean, string or [number,number]>', unit: '<unit string or null>', sourceRefs: native.constraint!.sourceRefs },
    intentConstraint: { text: '<requirement intent, 1..120 characters>', sourceRefs: native.constraint!.sourceRefs },
    targetForms: {
      metric: ['{type:"rhino.objectCount",query}', '{type:"artifact.scalar",artifactRef,jsonPointer,valueType:"number"|"boolean"|"string",unit}'],
      selection: ['{type:"rhino.objects",query}'],
      region: ['{type:"world.aabb",min:[x,y,z],max:[x,y,z],unit,match:"intersects"|"contains"}'],
      view: ['{type:"rhino.openViewport",viewportName}'],
      intent: ['{type:"artifact.whole",artifactRef}', '{type:"artifact.text",artifactRef,excerpt,start?,end?}', '{type:"artifact.region",artifactRef,pageId,box:{x,y,w,h},annotationId?}'],
    },
  };
}

export function anchorDraftGuidance(source: ArtifactRef, author = anchorDraftPlaceholderAuthor()): string {
  return [
    'This is metadata-only drafting of unverified requirement anchors, not Rhino/Grasshopper execution or a claim that a design meets the brief. Use the supplied requirements and this contract; application-source searches and workspace TODO/code files are unnecessary for this task.',
    'Return one complete entity per requirement. Replace every <...> template marker from the real requirement; do not submit the template unchanged. Copy exact anchorId, title (1..160 characters) and parentAnchorRef. Preserve a supplied requirement.target exactly. Choose a meaningful supported target and a non-null constraint; numeric and intent constraints have different shapes below. Derive conditions and units from the requirement, never from this template. lt/lte/gt/gte require a finite number; between requires an ordered pair of finite numbers. Intent constraints use text, not operator/value/unit.',
    'For a file row at zero-based index i, use locator /requirements/i/text. A batch already supplies requirement.locator: copy it exactly, retaining the original full-file index. Include the exact requirements artifactRef shown below in constraint.sourceRefs and include {ref:that same source ref,purpose:"requirement"} in assetRefs. The required citation is this requirements artifact, not a file path or requirement.source. Any other references must be readable authorized exact versions; do not invent references.',
    'Copy the full unverified state, projection:null and shared:[] from the template. No host observations, observed values or evidence are requested. query supports ids/names/objectTypes/layers arrays, userStrings string map, visible/selected booleans and needs at least one real predicate; do not invent selectors. Unknown fields are rejected.',
    'Copy authors from the template. The native publisher first validates its shape, then replaces it with its actual server run/tool-call/time. A placeholder author is syntax only, not execution evidence; never guess a toolCallId or claim human authorship. A closed batch receives its actual server author in this same slot.',
    'Anchor draft contract JSON (template markers are instructions for filling fields, not design answers):',
    canonicalAnchorJson(anchorDraftContract(source, author)),
    'End anchor draft contract.',
  ].join('\n');
}
