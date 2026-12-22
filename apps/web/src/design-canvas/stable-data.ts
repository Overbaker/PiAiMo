// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { isValidElement } from 'react';

const isPlain = (value: unknown): value is Record<string, unknown> => {
  if (!value || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

/**
 * Structural equality for service data (plain objects, arrays, primitives). Class instances compare by
 * identity; `undefined` members count as absent.
 */
export function sameData(a: unknown, b: unknown, depth = 0): boolean {
  if (Object.is(a, b)) return true;
  if (depth > 48 || typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((value, index) => sameData(value, b[index], depth + 1));
  if (Array.isArray(b) || !isPlain(a) || !isPlain(b)) return false;
  return sameMembers(a, b, (x, y) => sameData(x, y, depth + 1));
}

function sameMembers(a: Record<string, unknown>, b: Record<string, unknown>, same: (x: unknown, y: unknown) => boolean): boolean {
  const keys = Object.keys(a).filter(key => a[key] !== undefined), other = Object.keys(b).filter(key => b[key] !== undefined);
  return keys.length === other.length && keys.every(key => Object.hasOwn(b, key) && same(a[key], b[key]));
}

/** Keeps the previous value (and unchanged members of a keyed list) when the new one carries the same content. */
export function keepSame<T>(previous: T, next: T, key?: (value: T extends readonly (infer Item)[] ? Item : never) => string): T {
  if (Object.is(previous, next)) return previous;
  if (!Array.isArray(previous) || !Array.isArray(next) || !key) return sameData(previous, next) ? previous : next;
  const old = new Map(previous.map(value => [key(value), value]));
  let changed = previous.length !== next.length;
  const merged = next.map((value, index) => {
    const kept = old.get(key(value));
    const result = kept !== undefined && sameData(kept, value) ? kept : value;
    if (result !== previous[index]) changed = true;
    return result;
  });
  return (changed ? merged : previous) as T;
}

/**
 * Card data equality: functions are interchangeable (callers route them through `stableCardData`) and
 * React elements are equal when their type, key and props are.
 */
export function sameCardData(a: unknown, b: unknown, depth = 0): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a === 'function' && typeof b === 'function') return true;
  if (depth > 48 || typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((value, index) => sameCardData(value, b[index], depth + 1));
  if (Array.isArray(b)) return false;
  if (isValidElement(a) || isValidElement(b)) {
    if (!isValidElement(a) || !isValidElement(b) || a.type !== b.type || a.key !== b.key) return false;
    return sameCardData(a.props, b.props, depth + 1);
  }
  if (!isPlain(a) || !isPlain(b)) return false;
  return sameMembers(a, b, (x, y) => sameCardData(x, y, depth + 1));
}

type Path = Array<string | number>;
const at = (value: unknown, path: Path): unknown => path.reduce<unknown>((current, part) => current && typeof current === 'object' ? (current as Record<string | number, unknown>)[part] : undefined, value);

/** Replaces every function in plain objects and arrays with the stable forwarder for its path. */
function forwardFunctions<T>(value: T, forwarder: (path: Path) => unknown, path: Path = []): T {
  if (typeof value === 'function') return forwarder(path) as T;
  if (Array.isArray(value)) {
    const items = value.map((item, index) => forwardFunctions(item, forwarder, [...path, index]));
    return (items.some((item, index) => item !== value[index]) ? items : value) as T;
  }
  if (!isPlain(value) || isValidElement(value)) return value;
  const entries = Object.entries(value).map(([key, item]) => [key, forwardFunctions(item, forwarder, [...path, key])] as const);
  return (entries.some(([key, item]) => item !== value[key]) ? Object.fromEntries(entries) : value) as T;
}

/**
 * Per-card data cache: a card whose content is unchanged keeps the same data object, so `memo` card
 * components skip rendering. Its callbacks keep one identity per card and path for the card's lifetime
 * and always call the most recent closure, so effects that depend on them are not re-run.
 */
export class StableCardData<T extends object> {
  private readonly entries = new Map<string, { raw: T; stable: T }>();
  private readonly latest = new Map<string, T>();
  private readonly forwarders = new Map<string, Map<string, unknown>>();
  private seen = new Set<string>();
  begin(): void { this.seen = new Set(); }
  get(key: string, next: T): T {
    this.seen.add(key); this.latest.set(key, next);
    const entry = this.entries.get(key);
    if (entry && sameCardData(entry.raw, next)) return entry.stable;
    let forwarders = this.forwarders.get(key);
    if (!forwarders) { forwarders = new Map(); this.forwarders.set(key, forwarders); }
    const cached = forwarders;
    const stable = forwardFunctions(next, path => {
      const id = JSON.stringify(path);
      let forward = cached.get(id);
      if (!forward) { forward = (...args: unknown[]) => { const current = at(this.latest.get(key), path); return typeof current === 'function' ? current(...args) : undefined; }; cached.set(id, forward); }
      return forward;
    });
    this.entries.set(key, { raw: next, stable }); return stable;
  }
  /** Forgets cards not produced since `begin`. */
  end(): void { for (const key of [...this.entries.keys()]) if (!this.seen.has(key)) { this.entries.delete(key); this.latest.delete(key); this.forwarders.delete(key); } }
}
