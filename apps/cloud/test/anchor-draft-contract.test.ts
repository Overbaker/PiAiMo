// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Artifact, ArtifactRef } from '@aimo/contracts';
import { anchorDraftContract, anchorDraftGuidance, anchorDraftPlaceholderAuthor } from '../src/anchor-draft-contract.js';
import { ANCHOR_SCHEMA, canonicalAnchorJson, unverifiedAnchorState, validateAnchorContent, type AnchorV1, type AnchorValidationContext } from '../src/anchor-entities.js';
import { briefAnchorBatchPrompt } from '../src/brief-anchor-batch.js';

const source: ArtifactRef = { artifactId: 'requirements', version: 1 }, other: ArtifactRef = { artifactId: 'other-readable', version: 1 };
const author = { kind: 'agent' as const, runId: 'actual-run', toolCallId: 'actual-call', at: '2026-10-22T00:00:00.000Z' };
const text = JSON.stringify({ requirements: [{ text: 'Provide at least eleven elements.' }], value: 11 });
const context: AnchorValidationContext = { projectId: 'project', author,
  getArtifact(ref) {
    if (![source.artifactId, other.artifactId].includes(ref.artifactId) || ref.version !== 1) throw new Error('missing artifact');
    return { ...ref, projectId: 'project', mediaType: 'application/json', kind: 'json', name: 'requirements.json', size: Buffer.byteLength(text),
      contentHash: 'sha256:' + 'a'.repeat(64), availability: 'available', origin: 'generated', previewRefs: [], parentRefs: [], createdAt: author.at } as Artifact;
  }, readArtifact: () => text,
};
function filledTemplate(): AnchorV1 {
  const contract = anchorDraftContract(source), ref = { ...contract.numericConstraint.sourceRefs[0]!, locator: '/requirements/0/text' };
  return { ...contract.anchorTemplate, anchorId: 'brief:fixture:1', title: 'Element count', kind: 'metric', target: { type: 'rhino.objectCount', query: { names: ['requirement elements'] } },
    constraint: { ...contract.numericConstraint, operator: 'gte', value: 11, unit: '1', sourceRefs: [ref] }, assetRefs: [{ ref, purpose: 'requirement' }], parentAnchorRef: null } as AnchorV1;
}

test('shared draft scaffold uses native schema/defaults/ref nesting and accepts a filled numeric or intent definition', () => {
  const contract = anchorDraftContract(source);
  assert.equal(contract.anchorTemplate.schemaVersion, ANCHOR_SCHEMA);
  assert.deepEqual(contract.anchorTemplate.state, unverifiedAnchorState());
  assert.deepEqual(contract.anchorTemplate.assetRefs, [{ ref: contract.numericConstraint.sourceRefs[0], purpose: 'requirement' }]);
  assert.deepEqual(contract.intentConstraint.sourceRefs, contract.numericConstraint.sourceRefs);
  const anchor = filledTemplate();
  const validated = validateAnchorContent(canonicalAnchorJson(anchor), context);
  assert.deepEqual(validated.authors, [author]);
  assert.deepEqual(anchor.authors, [anchorDraftPlaceholderAuthor()]);
  const intent = { ...anchor, kind: 'intent', target: { type: 'artifact.whole', artifactRef: source },
    constraint: { ...contract.intentConstraint, text: 'Retain the rhythm described in the requirement.', sourceRefs: anchor.constraint!.sourceRefs } };
  assert.equal(validateAnchorContent(canonicalAnchorJson(intent), context).kind, 'intent');
  assert.deepEqual(Object.keys(intent.constraint).sort(), ['sourceRefs', 'text']);
});

test('the original validator still refuses incomplete state, malformed source/asset refs and unreadable artifact refs', () => {
  const missing = filledTemplate(); delete (missing.state as any).documentVersion;
  assert.throws(() => validateAnchorContent(canonicalAnchorJson(missing), context));
  const flat = filledTemplate(); flat.constraint!.sourceRefs = [source as any];
  assert.throws(() => validateAnchorContent(canonicalAnchorJson(flat), context));
  const asset = filledTemplate(); asset.assetRefs = [{ ...source, purpose: 'requirement' } as any];
  assert.throws(() => validateAnchorContent(canonicalAnchorJson(asset), context));
  const wrong = filledTemplate(); (wrong.constraint!.sourceRefs[0] as any).artifactRef = { artifactId: 'missing', version: 1 };
  assert.throws(() => validateAnchorContent(canonicalAnchorJson(wrong), context));
  assert.equal((wrong.constraint!.sourceRefs[0] as any).artifactRef.artifactId, 'missing', 'wrong source must not be repaired');
});

test('ordinary draft guidance retains additional readable sources/assets and artifact targets; batch keeps its existing stricter scope', () => {
  const anchor = filledTemplate(), extra = { kind: 'artifact' as const, artifactRef: other, locator: '/value' };
  anchor.constraint!.sourceRefs.push(extra); anchor.assetRefs.push({ ref: extra, purpose: 'context' });
  anchor.target = { type: 'artifact.scalar', artifactRef: other, jsonPointer: '/value', valueType: 'number', unit: '1' };
  assert.equal(validateAnchorContent(canonicalAnchorJson(anchor), context).assetRefs.length, 2);
  const ordinary = anchorDraftGuidance(source);
  assert.match(ordinary, /Include the exact requirements artifactRef/);
  assert.match(ordinary, /Any other references must be readable authorized exact versions/);
  assert.doesNotMatch(ordinary, /must contain exactly|Any artifact target must use/);
  const spec = { id: 'batch', purpose: 'Draft', stageIds: ['brief:fixture:1'], contractHash: 'fixture', payload: { source } };
  const batch = briefAnchorBatchPrompt(spec, author);
  assert.equal(batch.system.includes(anchorDraftGuidance(source, author)), true);
  assert.match(batch.system, /must contain exactly the one frozen requirements source ref/);
  assert.match(batch.system, /Any artifact target must use contract.payload.source/);
});
