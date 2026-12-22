// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/** Limits apply before schema validation so malformed traffic cannot allocate unbounded trees. */
export interface JsonLimits {
  maxBytes: number;
  maxDepth: number;
  maxNodes: number;
  maxStringLength: number;
}

export const DEFAULT_JSON_LIMITS: Readonly<JsonLimits> = Object.freeze({
  maxBytes: 4_194_304,
  maxDepth: 64,
  maxNodes: 100_000,
  maxStringLength: 262_144,
});

const forbiddenKeys = new Set(['__proto__', 'prototype', 'constructor']);

export class ContractValidationError extends Error {
  readonly code = 'invalid_contract';
  constructor(message: string, readonly issues: readonly string[] = []) {
    super(message);
    this.name = 'ContractValidationError';
  }
}

function limitsFor(overrides: Partial<JsonLimits>): JsonLimits {
  const limits = { ...DEFAULT_JSON_LIMITS, ...overrides };
  for (const limit of Object.values(limits)) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new ContractValidationError('Invalid JSON parser limits.');
  }
  return limits;
}

/** A strict JSON reader. JSON.parse alone silently accepts duplicate keys and overflowing numbers. */
export function parseJson<T = unknown>(source: string, overrides: Partial<JsonLimits> = {}): T {
  const limits = limitsFor(overrides);
  if (typeof source !== 'string' || source.length > limits.maxBytes || new TextEncoder().encode(source).length > limits.maxBytes) {
    throw new ContractValidationError('JSON exceeds the message byte limit.');
  }
  let position = 0;
  let nodes = 0;
  const fail = (reason: string): never => { throw new ContractValidationError(reason + ' At JSON offset ' + position + '.'); };
  const whitespace = (): void => { while (/^[\x20\t\r\n]$/.test(source[position] ?? '')) position++; };
  const readString = (): string => {
    const start = position++;
    let closed = false;
    while (position < source.length) {
      const char = source[position++];
      if (char === '\\') { position++; continue; }
      if (char === '"') { closed = true; break; }
    }
    if (!closed) fail('Unterminated JSON string');
    let result: string;
    try { result = JSON.parse(source.slice(start, position)) as string; } catch { return fail('Invalid JSON string'); }
    if (result.length > limits.maxStringLength) fail('JSON string exceeds its limit');
    // UTF-8 transports cannot preserve lone UTF-16 surrogate code units consistently.
    if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(result)) fail('Unpaired Unicode surrogate');
    return result;
  };
  const value = (depth: number): unknown => {
    if (depth > limits.maxDepth || ++nodes > limits.maxNodes) fail('JSON structural limit exceeded');
    whitespace();
    const char = source[position];
    if (char === '"') return readString();
    if (char === '{') {
      position++;
      whitespace();
      const result: Record<string, unknown> = {};
      const keys = new Set<string>();
      if (source[position] === '}') { position++; return result; }
      while (true) {
        whitespace();
        if (source[position] !== '"') fail('Expected object key');
        const key = readString();
        if (keys.has(key)) fail('Duplicate JSON object key');
        if (forbiddenKeys.has(key)) fail('Reserved JSON object key');
        keys.add(key);
        whitespace();
        if (source[position++] !== ':') fail('Expected colon');
        result[key] = value(depth + 1);
        whitespace();
        const next = source[position++];
        if (next === '}') return result;
        if (next !== ',') fail('Expected object separator');
      }
    }
    if (char === '[') {
      position++;
      whitespace();
      const result: unknown[] = [];
      if (source[position] === ']') { position++; return result; }
      while (true) {
        result.push(value(depth + 1));
        whitespace();
        const next = source[position++];
        if (next === ']') return result;
        if (next !== ',') fail('Expected array separator');
      }
    }
    for (const [literal, decoded] of [['true', true], ['false', false], ['null', null]] as const) {
      if (source.startsWith(literal, position)) { position += literal.length; return decoded; }
    }
    const number = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(source.slice(position));
    if (!number) return fail('Expected JSON value');
    position += number[0].length;
    const decoded = Number(number[0]);
    if (!Number.isFinite(decoded)) fail('Non-finite JSON number');
    return decoded;
  };
  const result = value(0);
  whitespace();
  if (position !== source.length) fail('Unexpected trailing JSON content');
  return result as T;
}

/** Sorted object keys, original array order, finite JSON numbers, UTF-8 hashing input. */
export function canonicalJson(value: unknown, overrides: Partial<JsonLimits> = {}): string {
  const limits = limitsFor(overrides);
  const ancestors = new Set<object>();
  let nodes = 0;
  const encode = (entry: unknown, depth: number): string => {
    if (depth > limits.maxDepth || ++nodes > limits.maxNodes) throw new ContractValidationError('JSON structural limit exceeded.');
    if (entry === null) return 'null';
    if (typeof entry === 'string') {
      if (entry.length > limits.maxStringLength) throw new ContractValidationError('JSON string exceeds its limit.');
      if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(entry)) throw new ContractValidationError('Unpaired Unicode surrogate.');
      return JSON.stringify(entry);
    }
    if (typeof entry === 'boolean') return entry ? 'true' : 'false';
    if (typeof entry === 'number' && Number.isFinite(entry)) return JSON.stringify(entry);
    if (typeof entry !== 'object') throw new ContractValidationError('Value is not JSON data.');
    if (ancestors.has(entry)) throw new ContractValidationError('Cyclic JSON data.');
    if (!Array.isArray(entry) && Object.getPrototypeOf(entry) !== Object.prototype && Object.getPrototypeOf(entry) !== null) throw new ContractValidationError('JSON object must have a plain prototype.');
    ancestors.add(entry);
    let encoded: string;
    if (Array.isArray(entry)) {
      // Do not silently turn sparse arrays or undefined into null.
      const values: string[] = [];
      for (let index = 0; index < entry.length; index++) values.push(encode(entry[index], depth + 1));
      encoded = '[' + values.join(',') + ']';
    } else {
      if (Object.getOwnPropertySymbols(entry).length) throw new ContractValidationError('JSON object has symbol keys.');
      encoded = '{' + Object.keys(entry).sort().map((key) => {
        if (forbiddenKeys.has(key)) throw new ContractValidationError('Reserved JSON object key.');
        const descriptor = Object.getOwnPropertyDescriptor(entry, key);
        if (!descriptor || !('value' in descriptor)) throw new ContractValidationError('JSON object has an accessor.');
        return JSON.stringify(key) + ':' + encode(descriptor.value, depth + 1);
      }).join(',') + '}';
    }
    ancestors.delete(entry);
    return encoded;
  };
  const encoded = encode(value, 0);
  if (encoded.length > limits.maxBytes || new TextEncoder().encode(encoded).length > limits.maxBytes) throw new ContractValidationError('JSON exceeds the message byte limit.');
  return encoded;
}
