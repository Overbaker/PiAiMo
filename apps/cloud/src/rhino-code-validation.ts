// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ExecutionResult, ExecutionSnapshot } from '@aimo/contracts';

export const GH_RHINO_CODE = 'gh_types_in_rhino_lane';
export const GH_RHINO_MESSAGE = 'Grasshopper/GH_IO types are unavailable in the Rhino CSharpCode lane. Use GH native operations for GH state, or the GhCode lane on a GhComponent target for GH code. No document was accessed; no repair execution is required.';
const reflectionWarning = 'Avoid string-based reflection into Grasshopper in the Rhino lane; use GH native operations for GH state or the GhCode lane for GH code.';

/** C# preprocessor booleans: undefined symbols are false, as in the host compiler. */
function preprocessorCondition(expression: string, symbols: Set<string>): boolean {
  const parts = expression.replace(/\/\*.*?\*\//g, '').replace(/\/\/.*$/, '').match(/&&|\|\||==|!=|[!()]|[A-Za-z_]\w*/g) ?? [];
  let at = 0;
  const atom = (): boolean => {
    const token = parts[at++];
    if (token === '!') return !atom();
    if (token === '(') { const value = or(); if (parts[at++] !== ')') return false; return value; }
    return token === 'true' || token !== undefined && token !== 'false' && symbols.has(token);
  };
  const equality = (): boolean => {
    let value = atom();
    while (parts[at] === '==' || parts[at] === '!=') { const op = parts[at++], right = atom(); value = op === '==' ? value === right : value !== right; }
    return value;
  };
  const and = (): boolean => {
    let value = equality();
    while (parts[at] === '&&') { at++; const right = equality(); value = value && right; }
    return value;
  };
  const or = (): boolean => {
    let value = and();
    while (parts[at] === '||') { at++; const right = and(); value = value || right; }
    return value;
  };
  const value = or();
  return at === parts.length && value;
}

/** Deliberately narrow: no identifier binding or scope inference. The compiler owns all other forms. */
function referencesGhNamespace(tokens: string[]): boolean {
  const root = (token: string | undefined) => token === 'Grasshopper' || token === 'GH_IO';
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i] === 'global' && tokens[i + 1] === ':' && tokens[i + 2] === ':' && root(tokens[i + 3])) return true;
    if (tokens[i] !== 'using') continue;
    let j = i + 1;
    if (tokens[j] === 'static') j++;
    if (tokens[j + 1] === '=') j += 2;
    if (tokens[j + 1] === ':' && tokens[j + 2] === ':') j += 3;
    if (root(tokens[j]) && ['.', ';'].includes(tokens[j + 1] ?? '')) return true;
  }
  return false;
}

/** A lexical routing check, not a C# compiler. Comments and literal text are inert;
 * interpolation expressions remain code (including nested strings and raw literals). */
export function inspectRhinoCode(source: string): { code?: string; message?: string; warnings: string[] } {
  const tokens: string[] = [], literals: string[] = [];
  let i = 0, active = true;
  const symbols = new Set<string>();
  const branches: Array<{ parent: boolean; matched: boolean }> = [];
  const scan = (closing = ''): void => {
    let depth = 0, parentheses = 0;
    while (i < source.length) {
      // Process directives only at a physical line start outside comments and literals.
      if (i === 0 || source[i - 1] === '\n') {
        const end = source.indexOf('\n', i), line = source.slice(i, end < 0 ? source.length : end);
        const directive = /^\s*#\s*(\w+)\b(.*)$/.exec(line);
        if (directive) {
          const name = directive[1], argument = directive[2]!.trim();
          if (name === 'if') { const condition = preprocessorCondition(argument, symbols); branches.push({ parent: active, matched: condition }); active = active && condition; }
          else if (name === 'elif' || name === 'else') {
            const branch = branches.at(-1);
            if (branch) { const condition = !branch.matched && (name === 'else' || preprocessorCondition(argument, symbols)); active = branch.parent && condition; branch.matched ||= condition; }
          } else if (name === 'endif') active = branches.pop()?.parent ?? true;
          else if (active && name === 'define') symbols.add(argument.split(/\s/)[0]!);
          else if (active && name === 'undef') symbols.delete(argument.split(/\s/)[0]!);
          i = end < 0 ? source.length : end + 1; continue;
        }
      }
      if (!active) { const end = source.indexOf('\n', i); i = end < 0 ? source.length : end + 1; continue; }
      if (closing && depth === 0 && source.startsWith(closing, i)) { i += closing.length; return; }
      if (source.startsWith('//', i)) { const end = source.indexOf('\n', i + 2); i = end < 0 ? source.length : end; continue; }
      if (source.startsWith('/*', i)) { const end = source.indexOf('*/', i + 2); i = end < 0 ? source.length : end + 2; continue; }
      if (source[i] === "'") {
        i++;
        while (i < source.length) { const c = source[i++]; if (c === '\\') i++; else if (c === "'") break; }
        continue;
      }
      const start = /^(\$@|@\$?|\$*)("+)/.exec(source.slice(i));
      if (start) {
        const prefix = start[1]!, raw = start[2]!.length >= 3;
        const quotes = raw ? start[2]!.length : 1;
        const dollars = prefix.replaceAll('@', '').length;
        const verbatim = prefix.includes('@');
        i += prefix.length + quotes;
        let text = '';
        while (i < source.length) {
          if (source.startsWith('"'.repeat(quotes), i)) {
            if (!raw && verbatim && source.startsWith('""', i)) { text += '"'; i += 2; continue; }
            i += quotes; break;
          }
          if (!raw && !verbatim && source[i] === '\\') { text += source.slice(i, i + 2); i += 2; continue; }
          if (dollars && source.startsWith('{'.repeat(dollars), i)) {
            if (!raw && source.startsWith('{{', i)) { text += '{{'; i += 2; continue; }
            i += dollars; scan('}'.repeat(dollars)); continue;
          }
          text += source[i++];
        }
        literals.push(text); tokens.push('<literal>'); continue;
      }
      const identifier = /^@?(?:[\p{L}_]|\\u[0-9a-fA-F]{4}|\\U[0-9a-fA-F]{8})(?:[\p{L}\p{N}_]|\\u[0-9a-fA-F]{4}|\\U[0-9a-fA-F]{8})*/u.exec(source.slice(i));
      if (identifier) {
        const decoded = identifier[0].replace(/^@/, '').replace(/\\(?:u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8}))/g, (_, short: string, long: string) => {
          const point = parseInt(short ?? long, 16); return point <= 0x10ffff ? String.fromCodePoint(point) : '_';
        });
        // Escaped identifiers such as @using/@global are not directive keywords.
        tokens.push((identifier[0].startsWith('@') || identifier[0].includes('\\')) && ['using', 'static', 'global'].includes(decoded) ? '@' + decoded : decoded);
        i += identifier[0].length; continue;
      }
      const c = source[i++]!;
      if (closing && depth === 0 && parentheses === 0 && c === ':' && source[i] !== ':' && source[i - 2] !== ':') {
        // An interpolation's format component is literal text, not a member expression.
        while (i < source.length && !source.startsWith(closing, i)) i++;
        continue;
      }
      if (c === '(' || c === '[') parentheses++;
      if (c === ')' || c === ']') parentheses--;
      if (c === '{') depth++;
      if (c === '}') depth--;
      if (!/\s/.test(c)) tokens.push(c);
    }
  };
  scan();
  const usesTypes = referencesGhNamespace(tokens);
  const reflection = literals.some(text => /\b(?:Grasshopper|GH_IO)\b/.test(text))
    && (tokens.includes('GetType') || tokens.includes('GetAssemblies') || tokens.includes('Load') || tokens.includes('LoadFrom'));
  return { ...(usesTypes ? { code: GH_RHINO_CODE, message: GH_RHINO_MESSAGE } : {}), warnings: reflection ? [reflectionWarning] : [] };
}

/** No document window occurred: retain explicit no-dispatch evidence and reliable zero effects. */
export function rhinoRoutingRefusal(snapshot: ExecutionSnapshot, warnings: string[]): ExecutionResult {
  return {
    sourceEvidence: 'not_dispatched',
    snapshot: { ...snapshot, revision: snapshot.revision + 1, dispatchState: 'terminal', outcome: 'failed', resultCompleteness: 'complete',
      error: { traceId: snapshot.executionId, code: GH_RHINO_CODE, category: 'validation', message: GH_RHINO_MESSAGE, retryPolicy: 'never' } },
    report: { success: false, status: 'failed', code: GH_RHINO_CODE, summary: GH_RHINO_MESSAGE,
      compilation: { phase: 'None', succeeded: false, diagnostics: [] }, target: null, warnings,
      effects: { createdCount: 0, deletedCount: 0, modifiedCount: 0, createdIds: [], deletedIds: [], modifiedIds: [],
        createdIdsTruncated: false, deletedIdsTruncated: false, modifiedIdsTruncated: false,
        countsReliable: true, observedKinds: [], unobservedKinds: [], undoRecordComplete: false, rolledBack: false } },
  };
}
