// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { ArtifactRefSchema, Type, type HostApi, type HostContext, type HostResult, type CallIdentity, type TSchema } from '@aimo/host-api';
import { defineTool, type ToolRegistration } from '@earendil-works/pi-durable';
import { hostContext, toolResult } from '../host.js';

/** Optional extension-local port; the published host/wire contracts remain unchanged. */
export interface CoreCanvasPort {
  invoke(context: HostContext, identity: CallIdentity, operation: 'declare_delivery' | 'prepare_delivery' | 'create_visual' | 'annotate' | 'confirm_anchor' | 'decide' | 'set_constraint' | 'canvas_edit', input: Record<string, unknown>): Promise<HostResult<unknown>>;
}
export const canvasPort = (host: HostApi): CoreCanvasPort | undefined => (host as HostApi & { canvas?: CoreCanvasPort }).canvas;
const strict = { additionalProperties: false };
const unit = Type.Number({ minimum: 0, maximum: 1 });
const ResourceRefSchema = Type.Object({ resourceId: Type.String({ minLength: 1, maxLength: 4096 }), contentVersion: Type.String({ minLength: 1, maxLength: 4096 }) }, strict);
const locator = Type.Optional(Type.String({ maxLength: 4096 }));
const SourceRefSchema = Type.Union([
  Type.Object({ kind: Type.Literal('artifact'), artifactRef: ArtifactRefSchema, locator }, strict),
  Type.Object({ kind: Type.Literal('resource'), resourceRef: ResourceRefSchema, locator }, strict),
]);
const scalar = Type.Union([Type.Number(), Type.Boolean(), Type.String({ maxLength: 4096 })]);
const unitValue = Type.Union([Type.String({ minLength: 1, maxLength: 64 }), Type.Null()]);
/** constraint-authoring D3: the agent names the target and the requirement; the server assembles the anchor. */
export const SetConstraintSchema = Type.Object({
  name: Type.String({ minLength: 1, maxLength: 160 }),
  kind: Type.Union(['metric', 'selection', 'region', 'view', 'intent'].map(value => Type.Literal(value))),
  target: Type.Object({ type: Type.Union(['artifact.scalar', 'rhino.objectCount', 'rhino.objects', 'world.aabb', 'rhino.openViewport', 'artifact.region', 'artifact.text', 'artifact.whole'].map(value => Type.Literal(value))) }, { additionalProperties: true, description: 'artifact.scalar {artifactRef, jsonPointer, valueType, unit} | rhino.objectCount/rhino.objects {query} | world.aabb {min, max, unit, match} | rhino.openViewport {viewportName} | artifact.region {artifactRef,pageId,box:{x,y,w,h},annotationId?} (source-page normalized box) | artifact.text {artifactRef,excerpt (1–280),start?,end?} | artifact.whole {artifactRef}' }),
  constraint: Type.Optional(Type.Union([Type.Null(), Type.Object({ text: Type.String({ minLength: 1, maxLength: 120 }) }, strict), Type.Object({ operator: Type.Union(['eq', 'ne', 'lt', 'lte', 'gt', 'gte', 'between'].map(value => Type.Literal(value))), value: Type.Union([scalar, Type.Tuple([Type.Number(), Type.Number()])]), unit: unitValue }, strict)])),
  source: Type.Optional(Type.Union([Type.Literal('intent'), Type.Object({ artifactRef: ArtifactRefSchema, locator }, strict), SourceRefSchema], { description: '"intent" for the user\'s own words in this run, or the exact brief artifact with a JSON pointer / page locator.' })),
  observed: Type.Optional(Type.Object({ value: scalar, unit: unitValue, confidence: Type.Optional(unit), evidenceRefs: Type.Array(SourceRefSchema, { minItems: 1, maxItems: 16 }) }, strict)),
}, strict);
export const DeliveryDeclarationSchema = { deliverable: Type.Optional(Type.Union([Type.Literal('text'), Type.Literal('cards')])), expected: Type.Optional(Type.Integer({ minimum: 1, maximum: 128 })) };

export const CanvasEditSchema = Type.Object({
  action: Type.Optional(Type.Union([Type.Literal('list'), Type.Literal('edit')])),
  operations: Type.Optional(Type.Array(Type.Object({
    op: Type.Union(['group', 'ungroup', 'rename_group', 'fold', 'unfold', 'place', 'remove', 'move'].map(value => Type.Literal(value))),
    targets: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 160 }), { minItems: 1, maxItems: 150, uniqueItems: true })),
    title: Type.Optional(Type.String({ minLength: 1, maxLength: 160 })),
    artifactRef: Type.Optional(ArtifactRefSchema),
    position: Type.Optional(Type.Object({ x: Type.Number({ minimum: -10_000_000, maximum: 10_000_000 }), y: Type.Number({ minimum: -10_000_000, maximum: 10_000_000 }) }, strict)),
    relativeTo: Type.Optional(Type.String({ minLength: 1, maxLength: 160 })),
    side: Type.Optional(Type.Union(['right', 'below', 'left', 'above'].map(value => Type.Literal(value)))),
    gap: Type.Optional(Type.Number({ minimum: 0, maximum: 10_000 })),
  }, strict), { minItems: 1, maxItems: 20 })),
  reason: Type.Optional(Type.String({ minLength: 1, maxLength: 80 })),
}, strict);

export function canvasTools(port: CoreCanvasPort): ToolRegistration[] {
  const tool = (name: string, operation: Parameters<CoreCanvasPort['invoke']>[2], description: string, parameters: TSchema) => defineTool({
    name, description, parameters,
    async execute(raw, api, context) {
      const bound = await hostContext(api, context); if (!bound.ok) return toolResult(bound);
      return toolResult(await port.invoke(bound.value, { taskId: String(api.taskId), callId: api.callId }, operation, raw as Record<string, unknown>));
    },
  });
  return [
    tool('aimo_canvas_edit', 'canvas_edit', 'Edit this run\'s canvas only when asked. First action=list to see placementId, name, turn and protection (max 150). Use action=edit with 1–20 operations and reason (max 80). targets are placementIds. group (2+ same-container unlocked cards) and rename_group need title; ungroup, fold/unfold (turns or groups), remove (subtree, never tasks), move (position {x,y} in its container or relativeTo id + side right/below/left/above, optional gap). place needs an available project artifactRef, with optional position/relativeTo. Explain first. Ask mode or unnamed protected cards propose the whole edit; yolo otherwise applies with AI authorship. Never delete artifacts, edit inputs, views or hosts.', CanvasEditSchema),
    tool('aimo_declare_delivery', 'declare_delivery', 'Declare text or cards and the expected result count at the beginning of this run. Explicit explanations, descriptions and lists are text results. This reserves canvas slots and does not complete the run.', Type.Object(DeliveryDeclarationSchema, strict)),
    tool('aimo_create_visual', 'create_visual', 'Publish a static HTML, SVG, Mermaid or validated anchor artifact. Measurable design judgments must use anchor with exact evidence. Include the returned artifactRef and its sha256/size as a file deliverable in aimo_complete. Anchors drafted from a brief remain unverified and await confirmation.', Type.Object({ name: Type.String({ minLength: 1, maxLength: 200 }), format: Type.Union(['html', 'svg', 'mermaid', 'anchor'].map(value => Type.Literal(value))), content: Type.String({ minLength: 1, maxLength: 524288 }) }, strict)),
    tool('aimo_annotate', 'annotate', 'When spatial explanation is clearer on the image, annotate a frozen input or delivered artifact. Use 1-8 circles, boxes or arrows, normalized coordinates and labels of at most 40 characters. Annotations explain; they are not decisions.', Type.Object({ artifactRef: ArtifactRefSchema, pageId: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })), marks: Type.Array(Type.Object({ kind: Type.Union(['circle', 'box', 'arrow'].map(value => Type.Literal(value))), label: Type.String({ minLength: 1, maxLength: 40 }), box: Type.Optional(Type.Object({ x: unit, y: unit, w: unit, h: unit }, strict)), points: Type.Optional(Type.Tuple([Type.Tuple([unit, unit]), Type.Tuple([unit, unit])])) }, strict), { minItems: 1, maxItems: 8 }) }, strict)),
    tool('aimo_confirm_anchor', 'confirm_anchor', 'Confirm an authorized anchor using the same publication path as a person. Ask mode proposes without applying; yolo applies with agent authorship. A person can override the result.', Type.Object({ artifactRef: ArtifactRefSchema }, strict)),
    tool('aimo_set_constraint', 'set_constraint', 'Register a quantified or persistent qualitative requirement as a canvas constraint (person and AI share it). Give name, kind, target, constraint {operator, value, unit} or intent {text} and source ("intent" or the brief artifact with locator). Add observed {value, unit, evidenceRefs} when you measured it; intent observations require boolean value, unit:null, confidence and result artifact evidenceRefs; for a host target put the live document resource ref in evidenceRefs. The same target (and text for intent) returns the existing constraint; a person\'s requirement is never replaced. It is delivered automatically.', SetConstraintSchema),
    tool('aimo_decide', 'decide', 'List open decisions with action=list, or answer using actionId, expectedRevision and answers. Ask mode proposes; yolo applies with agent authorship. runId defaults to this run.', Type.Object({ action: Type.Optional(Type.Union([Type.Literal('list'), Type.Literal('answer')])), runId: Type.Optional(Type.String()), actionId: Type.Optional(Type.String()), expectedRevision: Type.Optional(Type.Integer({ minimum: 0 })), answers: Type.Optional(Type.Array(Type.Unknown(), { minItems: 1, maxItems: 16 })) }, strict)),
  ];
}
