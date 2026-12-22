// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { AnchorScopeSuggestionRequest, Artifact, ArtifactRef } from '@aimo/contracts';
import { fail } from './store.js';

export const ANCHOR_SCHEMA = 'aimo/anchor-entity/v1';
export const ANCHOR_MEDIA_TYPE = 'application/vnd.aimo.anchor+json';
export const ANCHOR_LIMITS = {
  chars: 524288,
  bytes: 1048576,
  depth: 16,
  nodes: 10000,
  string: 4096,
  chain: 256,
} as const;
export type AnchorKind = 'metric' | 'selection' | 'region' | 'view' | 'intent';
export type IntentTarget = AnchorScopeSuggestionRequest['target'];
export interface IntentConstraint { text: string; sourceRefs: AnchorSourceRef[] }
export type AnchorSourceRef =
  | { kind: 'artifact'; artifactRef: ArtifactRef; locator?: string }
  | { kind: 'resource'; resourceRef: { resourceId: string; contentVersion: string }; locator?: string };
export type AnchorAuthor =
  { kind: 'human'; principalId: string; at: string } | { kind: 'agent'; runId: string; toolCallId: string; at: string };
export interface AnchorConstraint {
  operator: 'eq' | 'ne' | 'lt' | 'lte' | 'gt' | 'gte' | 'between';
  value: number | boolean | string | [number, number];
  unit: string | null;
  sourceRefs: AnchorSourceRef[];
}
export interface AnchorState {
  status: 'unverified' | 'observed' | 'failed';
  value: number | boolean | string | null;
  unit: string | null;
  observedAt: string | null;
  sourceRunId: string | null;
  sourceExecutionId: string | null;
  documentVersion: unknown;
  resolvedCount: number | null;
  truncated: boolean;
  confidence: number | null;
  evidenceRefs: AnchorSourceRef[];
  error: { code: string; message: string } | null;
}
export interface AnchorQuery {
  ids?: string[];
  names?: string[];
  objectTypes?: string[];
  layers?: string[];
  userStrings?: Record<string, string>;
  visible?: boolean;
  selected?: boolean;
}
export type AnchorTarget =
  | IntentTarget
  | {
      type: 'artifact.scalar';
      artifactRef: ArtifactRef;
      jsonPointer: string;
      valueType: 'number' | 'boolean' | 'string';
      unit: string | null;
    }
  | { type: 'rhino.objectCount' | 'rhino.objects'; query: AnchorQuery }
  | {
      type: 'world.aabb';
      min: [number, number, number];
      max: [number, number, number];
      unit: string;
      match: 'intersects' | 'contains';
    }
  | { type: 'rhino.openViewport'; viewportName: string };
export interface AnchorV1 {
  schemaVersion: typeof ANCHOR_SCHEMA;
  anchorId: string;
  title: string;
  kind: AnchorKind;
  target: AnchorTarget;
  constraint: AnchorConstraint | IntentConstraint | null;
  state: AnchorState;
  projection: ArtifactRef | null;
  assetRefs: Array<{ ref: AnchorSourceRef; purpose: 'input' | 'requirement' | 'recipe' | 'output' | 'context' }>;
  shared: Array<{ anchorId: string; count: number }>;
  parentAnchorRef: ArtifactRef | null;
  authors: AnchorAuthor[];
}
/** Server-owned provenance; artifact metadata and uploaded JSON cannot grant publication trust. */
export interface AnchorPublicationRecord {
  version: number;
  anchorId: string;
  authorsKind: Array<AnchorAuthor['kind']>;
  parentAnchorRef: ArtifactRef | null;
  publishedAt: string;
  channel: 'agent' | 'human';
}
export function anchorPublicationKey(projectId: string, artifactId: string): string {
  return JSON.stringify([projectId, artifactId]);
}
export interface AnchorValidationContext {
  projectId: string;
  author?: AnchorAuthor;
  getArtifact(ref: ArtifactRef): Artifact;
  readArtifact(ref: ArtifactRef): string;
  getAnchorPublication?(ref: ArtifactRef): AnchorPublicationRecord | undefined;
  /** Resolve a readable exact resource version in this project. */
  resourceExists?(resourceId: string, contentVersion: string): boolean;
}
const invalid = (message: string): never => fail(400, 'anchor_invalid', 'validation', message);
function check(condition: unknown, message: string): asserts condition {
  if (!condition) invalid(message);
}

/** Recursive descent keeps duplicate keys visible and bounds allocation before JSON.parse can discard them. Root depth is 0 (as in the contract JSON reader); keys are strings, values are nodes. */
export function parseAnchorJson(text: string): unknown {
  check(
    typeof text === 'string' &&
      text.length > 0 &&
      text.length <= ANCHOR_LIMITS.chars &&
      Buffer.byteLength(text) <= ANCHOR_LIMITS.bytes,
    '锚点内容超过字符或字节上限',
  );
  let at = 0,
    nodes = 0;
  const space = () => {
    while (/[\t\r\n ]/.test(text[at] ?? '\0')) at++;
  };
  const string = (): string => {
    check(text[at] === '"', '锚点 JSON 字符串无效');
    const start = at++;
    while (at < text.length) {
      const c = text[at++];
      if (c === '"') {
        let value: string;
        try {
          value = JSON.parse(text.slice(start, at));
        } catch {
          return invalid('锚点 JSON 字符串无效');
        }
        check(value.length <= ANCHOR_LIMITS.string, '锚点字符串超过 4096 字符');
        return value;
      }
      if (c === '\\') at++;
    }
    return invalid('锚点 JSON 字符串未结束');
  };
  const value = (depth: number): unknown => {
    check(depth <= ANCHOR_LIMITS.depth, '锚点 JSON 深度超过 16');
    check(++nodes <= ANCHOR_LIMITS.nodes, '锚点 JSON 节点超过 10000');
    space();
    if (text[at] === '"') return string();
    if (text[at] === '{') {
      at++;
      space();
      const result: Record<string, unknown> = {},
        keys = new Set<string>();
      if (text[at] === '}') {
        at++;
        return result;
      }
      while (true) {
        space();
        const key = string();
        check(!keys.has(key), '锚点 JSON 不允许重复键');
        check(!['__proto__', 'constructor'].includes(key), '锚点 JSON 含禁止的键');
        keys.add(key);
        space();
        check(text[at++] === ':', '锚点 JSON 缺少冒号');
        result[key] = value(depth + 1);
        space();
        const end = text[at++];
        if (end === '}') return result;
        check(end === ',', '锚点 JSON 对象无效');
      }
    }
    if (text[at] === '[') {
      at++;
      space();
      const result: unknown[] = [];
      if (text[at] === ']') {
        at++;
        return result;
      }
      while (true) {
        result.push(value(depth + 1));
        space();
        const end = text[at++];
        if (end === ']') return result;
        check(end === ',', '锚点 JSON 数组无效');
      }
    }
    for (const [token, result] of [
      ['true', true],
      ['false', false],
      ['null', null],
    ] as const)
      if (text.startsWith(token, at)) {
        at += token.length;
        return result;
      }
    const number = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(at));
    check(number, '锚点 JSON 值无效');
    at += number[0].length;
    const result = Number(number[0]);
    check(Number.isFinite(result), '锚点不允许非有限数');
    return result;
  };
  const result = value(0);
  space();
  check(at === text.length, '锚点 JSON 含多余内容');
  return result;
}
type Obj = Record<string, any>;
function object(value: unknown, required: string[], optional: string[] = []): Obj {
  check(value !== null && typeof value === 'object' && !Array.isArray(value), '锚点字段必须是对象');
  const result = value as Obj;
  check(
    required.every((key) => Object.hasOwn(result, key)),
    '锚点缺少必填字段',
  );
  check(
    Object.keys(result).every((key) => required.includes(key) || optional.includes(key)),
    '锚点含未知字段',
  );
  return result;
}
const str = (value: unknown, max = 4096): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const scalar = (value: unknown): boolean =>
  typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value));
const unit = (value: unknown) => value === null || str(value);
const timestamp = (value: unknown) =>
  typeof value === 'string' &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value) &&
  Number.isFinite(Date.parse(value));
function array(value: unknown, min: number, max: number): unknown[] {
  check(Array.isArray(value) && value.length >= min && value.length <= max, `锚点数组长度必须为 ${min}–${max}`);
  return value;
}
export function validateAnchorRef(value: unknown): ArtifactRef {
  const ref = object(value, ['artifactId', 'version']);
  check(
    str(ref.artifactId, 128) &&
      /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(ref.artifactId) &&
      Number.isSafeInteger(ref.version) &&
      ref.version >= 1,
    '成果引用必须是精确版本',
  );
  return ref as ArtifactRef;
}
function source(value: unknown): AnchorSourceRef {
  const ref = object(value, ['kind'], ['artifactRef', 'resourceRef', 'locator']);
  check(ref.locator === undefined || typeof ref.locator === 'string', '来源位置无效');
  if (ref.kind === 'artifact') {
    object(ref, ['kind', 'artifactRef'], ['locator']);
    validateAnchorRef(ref.artifactRef);
  } else {
    check(ref.kind === 'resource', '来源种类无效');
    object(ref, ['kind', 'resourceRef'], ['locator']);
    const resource = object(ref.resourceRef, ['resourceId', 'contentVersion']);
    check(str(resource.resourceId) && str(resource.contentVersion), '资源引用必须是精确版本');
  }
  return ref as AnchorSourceRef;
}
function query(value: unknown): void {
  const q = object(value, [], ['ids', 'names', 'objectTypes', 'layers', 'userStrings', 'visible', 'selected']);
  let predicates = 0;
  for (const key of ['ids', 'names', 'objectTypes', 'layers'])
    if (q[key] !== undefined) {
      const list = array(q[key], 0, 10000);
      check(
        list.every((item) => str(item)),
        '查询谓词必须是字符串',
      );
      predicates += list.length;
    }
  if (q.userStrings !== undefined) {
    check(
      q.userStrings && typeof q.userStrings === 'object' && !Array.isArray(q.userStrings),
      '用户文本查询必须是键值对象',
    );
    check(
      Object.entries(q.userStrings).every(([key, val]) => str(key) && typeof val === 'string'),
      '用户文本查询无效',
    );
    predicates += Object.keys(q.userStrings).length;
  }
  for (const key of ['visible', 'selected'])
    if (q[key] !== undefined) {
      check(typeof q[key] === 'boolean', '查询谓词必须是布尔值');
      predicates++;
    }
  check(predicates > 0, '查询至少需要一个谓词');
}
/** Shared by anchor publication and the read-only scope suggestion; offsets and annotation IDs are hints. */
export function validateIntentTarget(value: unknown): IntentTarget {
  const t = object(value, ['type', 'artifactRef'], ['pageId', 'box', 'annotationId', 'excerpt', 'start', 'end']);
  validateAnchorRef(t.artifactRef);
  if (t.type === 'artifact.region') {
    object(t, ['type', 'artifactRef', 'pageId', 'box'], ['annotationId']);
    check(str(t.pageId, 128) && (t.annotationId === undefined || str(t.annotationId)), '区域页码或标注提示无效');
    const b = object(t.box, ['x', 'y', 'w', 'h']);
    check(['x', 'y', 'w', 'h'].every(key => typeof b[key] === 'number' && Number.isFinite(b[key]) && b[key] >= 0 && b[key] <= 1)
      && b.w > 0 && b.h > 0 && b.x + b.w <= 1 && b.y + b.h <= 1, '区域框必须在源页归一化范围内且非空');
  } else if (t.type === 'artifact.text') {
    object(t, ['type', 'artifactRef', 'excerpt'], ['start', 'end']);
    check(str(t.excerpt, 280), '文字摘录必须为 1–280 字符');
    check((t.start === undefined && t.end === undefined) || (Number.isSafeInteger(t.start) && t.start >= 0 && Number.isSafeInteger(t.end) && t.end > t.start), '文字偏移必须成对且递增');
  } else {
    check(t.type === 'artifact.whole', '意图目标种类无效');
    object(t, ['type', 'artifactRef']);
  }
  return t as IntentTarget;
}

function shape(value: unknown): AnchorV1 {
  const a = object(value, [
    'schemaVersion',
    'anchorId',
    'title',
    'kind',
    'target',
    'constraint',
    'state',
    'projection',
    'assetRefs',
    'shared',
    'parentAnchorRef',
    'authors',
  ]);
  check(a.schemaVersion === ANCHOR_SCHEMA && str(a.anchorId) && str(a.title, 160), '锚点版本、身份或标题无效');
  const t = object(
    a.target,
    ['type'],
    ['artifactRef', 'jsonPointer', 'valueType', 'unit', 'query', 'min', 'max', 'match', 'viewportName', 'pageId', 'box', 'start', 'end', 'excerpt', 'annotationId'],
  );
  if (a.kind === 'intent') {
    validateIntentTarget(t);
  } else if (a.kind === 'metric' && t.type === 'artifact.scalar') {
    object(t, ['type', 'artifactRef', 'jsonPointer', 'valueType', 'unit']);
    validateAnchorRef(t.artifactRef);
    check(
      typeof t.jsonPointer === 'string' &&
        (t.jsonPointer === '' || /^(?:\/(?:[^~]|~[01])*)+$/.test(t.jsonPointer)) &&
        ['number', 'boolean', 'string'].includes(t.valueType) &&
        unit(t.unit),
      '指标成果指针、值类型或单位无效',
    );
  } else if (
    (a.kind === 'metric' && t.type === 'rhino.objectCount') ||
    (a.kind === 'selection' && t.type === 'rhino.objects')
  ) {
    object(t, ['type', 'query']);
    query(t.query);
  } else if (a.kind === 'region' && t.type === 'world.aabb') {
    object(t, ['type', 'min', 'max', 'unit', 'match']);
    array(t.min, 3, 3);
    array(t.max, 3, 3);
    check(
      t.min.every(
        (v: unknown, i: number) =>
          typeof v === 'number' &&
          Number.isFinite(v) &&
          typeof t.max[i] === 'number' &&
          Number.isFinite(t.max[i]) &&
          v <= t.max[i],
      ) &&
        str(t.unit) &&
        ['intersects', 'contains'].includes(t.match),
      '区域边界、单位或匹配方式无效',
    );
  } else if (a.kind === 'view' && t.type === 'rhino.openViewport') {
    object(t, ['type', 'viewportName']);
    check(str(t.viewportName), '视口名不能为空');
  } else invalid('锚点种类与代指不对应');
  if (a.kind === 'intent') {
    const c = object(a.constraint, ['text', 'sourceRefs']);
    check(str(c.text, 120), '意图要求必须为 1–120 字符');
    array(c.sourceRefs, 1, 16).forEach(source);
  } else if (a.constraint !== null) {
    const c = object(a.constraint, ['operator', 'value', 'unit', 'sourceRefs']);
    check(
      ['eq', 'ne', 'lt', 'lte', 'gt', 'gte', 'between'].includes(c.operator) && unit(c.unit),
      '要求运算符或单位无效',
    );
    if (c.operator === 'between') {
      array(c.value, 2, 2);
      check(
        c.value.every((v: unknown) => typeof v === 'number' && Number.isFinite(v)) && c.value[0] <= c.value[1],
        'between 必须是升序闭区间',
      );
    } else
      check(
        scalar(c.value) && (['eq', 'ne'].includes(c.operator) || typeof c.value === 'number'),
        '比较运算符要求数值',
      );
    const expected =
      t.type === 'artifact.scalar'
        ? t.valueType
        : ['rhino.objectCount', 'rhino.objects'].includes(t.type)
          ? 'number'
          : undefined;
    check(!expected || (Array.isArray(c.value) ? 'number' : typeof c.value) === expected, '要求与代指值类型必须一致');
    array(c.sourceRefs, 1, 16).forEach(source);
  }
  const s = object(a.state, [
    'status',
    'value',
    'unit',
    'observedAt',
    'sourceRunId',
    'sourceExecutionId',
    'documentVersion',
    'resolvedCount',
    'truncated',
    'confidence',
    'evidenceRefs',
    'error',
  ]);
  check(
    ['unverified', 'observed', 'failed'].includes(s.status) &&
      (s.value === null || scalar(s.value)) &&
      unit(s.unit) &&
      typeof s.truncated === 'boolean',
    '现状字段无效',
  );
  check(s.observedAt === null || timestamp(s.observedAt), '观察时间无效');
  for (const key of ['sourceRunId', 'sourceExecutionId']) check(s[key] === null || str(s[key]), '现状来源身份无效');
  check(s.resolvedCount === null || (Number.isSafeInteger(s.resolvedCount) && s.resolvedCount >= 0), '解析数量无效');
  check(
    s.confidence === null || (typeof s.confidence === 'number' && s.confidence >= 0 && s.confidence <= 1),
    '置信度必须为 0–1',
  );
  array(s.evidenceRefs, 0, 16).forEach(source);
  if (s.error !== null) {
    const e = object(s.error, ['code', 'message']);
    check(str(e.code) && str(e.message), '解析错误无效');
  }
  if (s.status === 'unverified')
    check(
      [
        'value',
        'unit',
        'observedAt',
        'sourceRunId',
        'sourceExecutionId',
        'documentVersion',
        'resolvedCount',
        'confidence',
        'error',
      ].every((key) => s[key] === null) &&
        !s.truncated &&
        s.evidenceRefs.length === 0,
      '未验证现状必须全空且未截断',
    );
  if (s.status === 'observed') {
    check(
      s.observedAt !== null && str(s.sourceRunId) && s.evidenceRefs.length > 0 && s.error === null,
      '有效观察需要时间、运行来源和证据，且不能带错误',
    );
    check(s.value !== null || a.constraint === null, '有要求的观察值不能为空');
    if (a.kind === 'intent')
      check(typeof s.value === 'boolean' && s.unit === null && s.confidence !== null && s.evidenceRefs.some((ref: AnchorSourceRef) => ref.kind === 'artifact'), '意图观察需要布尔判断、置信与结果成果证据，单位必须为空');
    else if (a.constraint !== null)
      check(
        typeof s.value === (Array.isArray(a.constraint.value) ? 'number' : typeof a.constraint.value),
        '观察与要求值类型必须一致',
      );
    if (t.type === 'artifact.scalar' && s.value !== null)
      check(typeof s.value === t.valueType, '观察与代指值类型必须一致');
    if (['rhino.objectCount', 'rhino.objects'].includes(t.type) && s.value !== null)
      check(typeof s.value === 'number', '构件数量观察必须为数值');
  }
  if (s.status === 'failed')
    check(s.observedAt !== null && s.error !== null && s.value === null, '解析失败需要时间和错误，值必须为空');
  if (a.projection !== null) {
    try {
      validateAnchorRef(a.projection);
    } catch {
      invalid('投影必须是本项目的 SVG、静态 HTML 或图片成果的精确版本');
    }
  }
  if (a.parentAnchorRef !== null) validateAnchorRef(a.parentAnchorRef);
  array(a.assetRefs, 0, 128).forEach((value) => {
    const asset = object(value, ['ref', 'purpose']);
    source(asset.ref);
    check(['input', 'requirement', 'recipe', 'output', 'context'].includes(asset.purpose), '资产用途无效');
  });
  array(a.shared, 0, 128).forEach((value) => {
    const shared = object(value, ['anchorId', 'count']);
    check(str(shared.anchorId) && Number.isSafeInteger(shared.count) && shared.count >= 0, '共享计数无效');
  });
  check(a.shared.length === 0, 'v1 共享计数必须为空');
  array(a.authors, 1, 16).forEach((value) => {
    const author = object(value, ['kind', 'at'], ['principalId', 'runId', 'toolCallId']);
    check(timestamp(author.at), '作者时间无效');
    if (author.kind === 'human') {
      object(author, ['kind', 'at', 'principalId']);
      check(str(author.principalId), '作者身份无效');
    } else {
      object(author, ['kind', 'at', 'runId', 'toolCallId']);
      check(author.kind === 'agent' && str(author.runId) && str(author.toolCallId), '作者身份无效');
    }
  });
  return a as AnchorV1;
}
export function canonicalAnchorJson(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonicalAnchorJson).join(',') + ']';
  if (value !== null && typeof value === 'object')
    return (
      '{' +
      Object.keys(value)
        .sort()
        .map((key) => JSON.stringify(key) + ':' + canonicalAnchorJson((value as Obj)[key]))
        .join(',') +
      '}'
    );
  return JSON.stringify(value);
}
export function canonicalizeDefinition(anchor: AnchorV1): string {
  return canonicalAnchorJson({ target: anchor.target, constraint: anchor.constraint });
}
/**
 * The definition a person's publication is compared on to decide whether observations survive: the same as
 * {@link canonicalizeDefinition}, except that a cited resource's contentVersion is evidence, not requirement. A
 * person's "still holds" refreshes those versions; the target, condition, cited resources and locators still count.
 */
export function canonicalizeRequirement(anchor: AnchorV1): string {
  const constraint = anchor.constraint && {
    ...anchor.constraint,
    sourceRefs: anchor.constraint.sourceRefs.map((ref) =>
      ref.kind === 'resource' ? { kind: ref.kind, resourceId: ref.resourceRef.resourceId, locator: ref.locator ?? null } : ref,
    ),
  };
  return canonicalAnchorJson({ target: anchor.target, constraint });
}
export function unverifiedAnchorState(): AnchorState {
  return {
    status: 'unverified',
    value: null,
    unit: null,
    observedAt: null,
    sourceRunId: null,
    sourceExecutionId: null,
    documentVersion: null,
    resolvedCount: null,
    truncated: false,
    confidence: null,
    evidenceRefs: [],
    error: null,
  };
}
export function validateAnchorContent(text: string, ctx: AnchorValidationContext): AnchorV1 {
  const a = shape(parseAnchorJson(text));
  const artifact = (ref: ArtifactRef, projection = false): Artifact => {
    let found: Artifact;
    try {
      found = ctx.getArtifact(ref);
    } catch {
      return invalid(projection ? '投影必须是本项目的 SVG、静态 HTML 或图片成果的精确版本' : '引用成果不存在或不可读');
    }
    check(
      found.projectId === ctx.projectId &&
        found.availability === 'available' &&
        found.artifactId === ref.artifactId &&
        found.version === ref.version,
      projection ? '投影必须是本项目的 SVG、静态 HTML 或图片成果的精确版本' : '引用成果必须是本项目可读的精确版本',
    );
    if (projection)
      check(
        ['image/svg+xml', 'text/html', 'image/png', 'image/jpeg', 'image/webp'].includes(found.mediaType),
        '投影必须是本项目的 SVG、静态 HTML 或图片成果的精确版本',
      );
    return found;
  };
  const sourceExists = (ref: AnchorSourceRef) => {
    if (ref.kind === 'artifact') artifact(ref.artifactRef);
    else
      check(
        ctx.resourceExists?.(ref.resourceRef.resourceId, ref.resourceRef.contentVersion),
        '引用资源不存在、不可读或版本不精确',
      );
  };
  if ('artifactRef' in a.target) artifact(a.target.artifactRef);
  a.assetRefs.forEach((asset) => sourceExists(asset.ref));
  a.constraint?.sourceRefs.forEach(sourceExists);
  a.state.evidenceRefs.forEach(sourceExists);
  if (a.projection) artifact(a.projection, true);
  let ref = a.parentAnchorRef,
    parent: AnchorV1 | undefined,
    human = false,
    depth = 0,
    latestObservation = -Infinity,
    descendantObservation = Infinity;
  const seen = new Set<string>();
  while (ref !== null) {
    check(++depth <= ANCHOR_LIMITS.chain && !seen.has(canonicalAnchorJson(ref)), '父链状态未知或超过 256 层，拒绝创建');
    seen.add(canonicalAnchorJson(ref));
    artifact(ref);
    const publication = ctx.getAnchorPublication?.(ref);
    check(publication && publication.version === ref.version, '父版必须是受信发布的锚点成果');
    check(publication.anchorId === a.anchorId, '父版必须属于同一锚点');
    let previous: AnchorV1;
    try {
      previous = shape(parseAnchorJson(ctx.readArtifact(ref)));
    } catch {
      return invalid('父链内容不可读或无效，拒绝创建');
    }
    check(previous.anchorId === a.anchorId, '父版必须属于同一锚点');
    check(
      canonicalAnchorJson(previous.parentAnchorRef) === canonicalAnchorJson(publication.parentAnchorRef),
      '父链内容与发布记录不一致，拒绝创建',
    );
    parent ??= previous;
    human ||= publication.authorsKind.includes('human');
    if (previous.state.observedAt !== null) {
      const observed = Date.parse(previous.state.observedAt);
      check(observed <= descendantObservation, '父链观察时间不单调，拒绝创建');
      descendantObservation = observed;
      latestObservation = Math.max(latestObservation, observed);
    }
    ref = publication.parentAnchorRef;
  }
  if (parent && ctx.author?.kind === 'agent' && human)
    check(canonicalizeDefinition(a) === canonicalizeDefinition(parent), '代指与要求只能由人修改');
  if (
    parent &&
    ctx.author?.kind === 'human' &&
    canonicalizeRequirement(a) !== canonicalizeRequirement(parent)
  ) {
    a.state = unverifiedAnchorState();
    a.shared = [];
  }
  if (a.kind === 'intent' && a.state.status === 'observed' && ctx.author) {
    // A human may reaffirm an existing judgment and refresh its evidence, but cannot mint a run's judgment.
    const judgment = ({ evidenceRefs: _evidence, ...state }: AnchorState) => canonicalAnchorJson(state);
    const retained = parent?.state.status === 'observed' && judgment(a.state) === judgment(parent.state);
    check(retained || (ctx.author.kind === 'agent' && a.state.sourceRunId === ctx.author.runId), '意图观察只能由判断所在运行的 AI 发布');
  }
  if (a.state.observedAt !== null) check(Date.parse(a.state.observedAt) >= latestObservation, '观察时间不能早于父链');
  if (ctx.author) a.authors = [ctx.author];
  // Stamping may increase bytes; validate the exact content that will be persisted too.
  shape(parseAnchorJson(canonicalAnchorJson(a)));
  return a;
}

/** What an agent supplies to register a constraint; the server fills the rest of AnchorV1. */
export interface ConstraintInput {
  name: string;
  kind: AnchorKind;
  target: AnchorTarget;
  constraint: Omit<AnchorConstraint, 'sourceRefs'> | Omit<IntentConstraint, 'sourceRefs'> | null;
  /** An observation with its evidence; absent means unverified. */
  observed?: { value: number | boolean | string; unit: string | null; confidence?: number; evidenceRefs: AnchorSourceRef[] };
}
/** Display hints are not identity; two requirements on one intent target may coexist. */
export function constraintTargetKey(kind: AnchorKind, target: unknown, text?: string): string {
  if (kind !== 'intent') return canonicalAnchorJson({ kind, target });
  const checked = validateIntentTarget(target);
  const { annotationId: _annotation, start: _start, end: _end, ...identity } = checked as IntentTarget & { annotationId?: string; start?: number; end?: number };
  return canonicalAnchorJson({ kind, target: identity, text });
}
/**
 * Assembles a complete AnchorV1 for `aimo_set_constraint` (constraint-authoring D3). Validation stays in
 * validateAnchorContent; the author placeholder is replaced by the server stamp.
 */
export function constraintAnchor(input: ConstraintInput, sourceRef: AnchorSourceRef | null, options: { anchorId: string; author: AnchorAuthor; parentAnchorRef: ArtifactRef | null; observedAt: string }): AnchorV1 {
  check(str(input.name, 160), '约束名称必须为 1–160 字符');
  check(input.constraint === null || sourceRef !== null, '约束需要来源');
  const observed = input.observed;
  const state: AnchorState = observed
    ? { ...unverifiedAnchorState(), status: 'observed', value: observed.value, unit: observed.unit, observedAt: options.observedAt, sourceRunId: options.author.kind === 'agent' ? options.author.runId : null, confidence: observed.confidence ?? null, evidenceRefs: observed.evidenceRefs }
    : unverifiedAnchorState();
  return {
    schemaVersion: ANCHOR_SCHEMA,
    anchorId: options.anchorId,
    title: input.name.trim(),
    kind: input.kind,
    target: input.target,
    constraint: input.constraint === null ? null : { ...input.constraint, sourceRefs: [sourceRef!] },
    state,
    projection: null,
    assetRefs: sourceRef ? [{ ref: sourceRef, purpose: 'requirement' }] : [],
    shared: [],
    parentAnchorRef: options.parentAnchorRef,
    authors: [options.author],
  };
}
/** Server-side record of the constraint anchors a run registered; delivery adds them so they stay visible. */
export const CONSTRAINT_OUTPUTS = 'run_constraint_outputs';
export function constraintOutputs(store: { get<T>(bucket: string, key: string): T | undefined }, runId: string): ArtifactRef[] {
  return store.get<ArtifactRef[]>(CONSTRAINT_OUTPUTS, runId) ?? [];
}
