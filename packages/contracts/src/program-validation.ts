import type { ArtifactRef, JsonObject, ParameterDefinition, ParameterProgram } from './generated/types.js';
import { canonicalJson } from './json.js';

export const PROGRAM_MEDIA_TYPE = 'application/vnd.aimo.parameter-program+json';
export const TASK_MEDIA_TYPE = 'application/vnd.aimo.task-node+json';
export const METRICS_MEDIA_TYPE = 'application/vnd.aimo.model-metrics+json';
const forbidden = new Set(['__proto__', 'prototype', 'constructor']);
export type ParameterValue = string | number | boolean;

export function parameterError(def: ParameterDefinition, value: unknown): string | null {
  const bad = (reason: string) => `${def.label}: ${reason}`;
  if (def.type === 'number' || def.type === 'integer') {
    if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > 1e12 || def.type === 'integer' && !Number.isSafeInteger(value)) return bad('请输入有效' + (def.type === 'integer' ? '整数' : '数值'));
    if (def.minimum !== undefined && value < def.minimum) return bad(`不得小于 ${def.minimum}`);
    if (def.maximum !== undefined && value > def.maximum) return bad(`不得大于 ${def.maximum}`);
    if (def.step !== undefined) { const ticks = (value - (def.minimum ?? 0)) / def.step; if (Math.abs(ticks - Math.round(ticks)) > 1e-7 * Math.max(1, Math.abs(ticks))) return bad(`步长为 ${def.step}`); }
  } else if (def.type === 'boolean') { if (typeof value !== 'boolean') return bad('请选择开关值'); }
  else if (typeof value !== 'string' || value.length > 4096) return bad('文字不得超过 4096 字符');
  else if (def.type === 'enum' && !def.options?.includes(value)) return bad('请选择列出的选项');
  return null;
}

export function createProgramValidator(validate: (name: 'ParameterProgram', value: unknown) => ParameterProgram): (value: unknown) => ParameterProgram {
  return function validateProgram(value: unknown): ParameterProgram {
    const program = validate('ParameterProgram', value);
    const names = new Set<string>(); const pointers = new Set<string>();
    for (const def of program.parameters) {
      if (forbidden.has(def.name) || names.has(def.name)) throw new Error(`参数名称重复或不可用：${def.name}`);
      names.add(def.name);
      if (def.minimum !== undefined && def.maximum !== undefined && def.minimum > def.maximum) throw new Error(`${def.label}: 最小值大于最大值`);
      if (def.type === 'enum' && (!def.options?.length || new Set(def.options).size !== def.options.length)) throw new Error(`${def.label}: 选项不能为空或重复`);
      for (const candidate of [def.default, program.values[def.name]]) { const error = parameterError(def, candidate); if (error) throw new Error(error); }
      if (program.execution.kind === 'operation') {
        const pointer = def.pointer ?? '/' + def.name;
        pointerParts(pointer);
        if ([...pointers].some(p => p === pointer || p.startsWith(pointer + '/') || pointer.startsWith(p + '/'))) throw new Error(`${def.label}: 参数路径重叠`);
        pointers.add(pointer);
      }
    }
    if (Object.keys(program.values).some(name => !names.has(name))) throw new Error('存在未声明的参数值');
    const fileSlots = new Set<string>();
    for (const binding of program.deviceFileBindings ?? []) {
      if (program.execution.kind !== 'operation' || binding.slot.stepIndex !== undefined) throw new Error('设备原件只能绑定单个 operation 的明确文件参数。');
      pointerParts(binding.slot.pointer);
      const slot = canonicalJson(binding.slot);
      if (fileSlots.has(slot) || program.inputBindings.some(input => canonicalJson(input.slot) === slot)) throw new Error('同一个文件参数只能选择一个云端或设备原件。');
      fileSlots.add(slot);
    }
    if (program.execution.kind === 'operation') materializeOperation(program);
    return program;
  };
}

export function programReferences(program: ParameterProgram): ArtifactRef[] {
  return [...(program.execution.kind === 'code' ? [program.execution.templateRef] : []), ...program.inputBindings.map(binding => binding.artifactRef)];
}

export function materializeCode(template: string, program: ParameterProgram): string {
  if (template.length > 262144 || !template.trim()) throw new Error('代码模板为空或超过大小限制');
  validatePlaceholderPositions(template);
  const used = new Set<string>();
  const result = template.replace(/\{\{aimo:([A-Za-z_][A-Za-z0-9_]*)\}\}/g, (_match, name: string) => {
    const def = program.parameters.find(field => field.name === name);
    if (!def) throw new Error(`代码引用了未声明的参数：${name}`);
    const value = program.values[name]; const error = parameterError(def, value); if (error) throw new Error(error);
    used.add(name);
    if (typeof value === 'string') return JSON.stringify(value).replace(/[\u007f-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
    if (typeof value === 'boolean') return String(value);
    // C# literals explicitly retain numeric type even for whole-valued doubles.
    return def.type === 'integer' ? `${value}` : `${value}d`;
  });
  if (result.includes('{{aimo:')) throw new Error('代码含无效参数标记');
  if (result.length > 262144) throw new Error('替换参数后的代码超过大小限制');
  for (const def of program.parameters) if (!used.has(def.name)) throw new Error(`代码未使用参数：${def.name}`);
  return result;
}

function validatePlaceholderPositions(template: string): void {
  let mode: 'code' | 'line' | 'block' | 'string' | 'char' | 'verbatim' | 'raw' = 'code'; let rawQuotes = 0;
  for (let i = 0; i < template.length; i++) {
    const c = template[i], next = template[i + 1];
    if (template.startsWith('{{aimo:', i) && mode !== 'code') throw new Error('参数标记必须是独立代码表达式，不能放在引号或注释中');
    if (mode === 'line') { if (c === '\n') mode = 'code'; continue; }
    if (mode === 'block') { if (c === '*' && next === '/') { mode = 'code'; i++; } continue; }
    if (mode === 'raw') { if (template.startsWith('"'.repeat(rawQuotes), i)) { mode = 'code'; i += rawQuotes - 1; } continue; }
    if (mode === 'verbatim') { if (c === '"') { if (next === '"') i++; else mode = 'code'; } continue; }
    if (mode === 'string' || mode === 'char') { if (c === '\\') i++; else if (c === (mode === 'string' ? '"' : "'")) mode = 'code'; continue; }
    if (c === '/' && next === '/') { mode = 'line'; i++; }
    else if (c === '/' && next === '*') { mode = 'block'; i++; }
    else if (c === "'") mode = 'char';
    else if (c === '"') { const quotes = /^"+/.exec(template.slice(i))![0].length; if (quotes >= 3) { mode = 'raw'; rawQuotes = quotes; i += quotes - 1; } else mode = template[i - 1] === '@' || template.slice(i - 2, i) === '@$' ? 'verbatim' : 'string'; }
  }
}

function pointerParts(pointer: string): string[] {
  if (!pointer.startsWith('/') || /~(?![01])/u.test(pointer)) throw new Error('参数路径必须是有效 JSON pointer');
  const parts = pointer.slice(1).split('/').map(p => p.replace(/~1/g, '/').replace(/~0/g, '~'));
  if (parts.some(p => forbidden.has(p) || !p)) throw new Error('参数路径不可用');
  return parts;
}

export function materializeOperation(program: ParameterProgram): JsonObject {
  if (program.execution.kind !== 'operation') throw new Error('程序不是 operation');
  const result = structuredClone(program.execution.baseParameters);
  for (const def of program.parameters) {
    const parts = pointerParts(def.pointer ?? '/' + def.name); let cursor: any = result;
    for (const part of parts.slice(0, -1)) { if (!cursor || typeof cursor !== 'object' || !Object.hasOwn(cursor, part)) throw new Error(`${def.label}: 参数路径不存在`); cursor = cursor[part]; }
    const last = parts.at(-1)!;
    if (!cursor || typeof cursor !== 'object' || Array.isArray(cursor) && (!/^(0|[1-9]\d*)$/.test(last) || Number(last) >= cursor.length)) throw new Error(`${def.label}: 参数路径不存在`);
    cursor[last] = program.values[def.name];
  }
  return result;
}
