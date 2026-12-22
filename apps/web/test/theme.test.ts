// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { m3Colors, m3TokenCss, SOURCE_COLOR } from '../src/theme/m3-tokens.js';
import { colorLiterals } from '../src/theme/color-lint.js';

const luminance = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map(index => { const c = parseInt(hex.slice(index, index + 2), 16) / 255; return c <= .03928 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4; });
  return .2126 * r! + .7152 * g! + .0722 * b!;
};
const contrast = (a: string, b: string): number => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x! + .05) / (y! + .05); };

test('generated text and surface pairs meet 4.5:1 and outlines meet 3:1 (UI13)', () => {
  const c = m3Colors();
  const text: Array<[string, string]> = [['on-primary', 'primary'], ['on-primary-container', 'primary-container'], ['on-surface', 'surface-container-lowest'], ['on-surface', 'surface-container-high'], ['on-surface-variant', 'surface-container-lowest'], ['on-surface-variant', 'surface-container'], ['on-error', 'error'], ['on-error-container', 'error-container'], ['on-secondary-container', 'secondary-container'], ['on-success', 'success'], ['on-success-container', 'success-container'], ['on-warning', 'warning'], ['on-warning-container', 'warning-container'], ['primary', 'surface-container-lowest'], ['error', 'surface-container-lowest'], ['warning', 'surface-container-lowest'], ['success', 'surface-container-lowest'], ['inverse-on-surface', 'inverse-surface']];
  for (const [fg, bg] of text) assert.ok(contrast(c[fg]!, c[bg]!) >= 4.5, `${fg} on ${bg}: ${contrast(c[fg]!, c[bg]!).toFixed(2)}`);
  assert.ok(contrast(c.outline!, c['surface-container-lowest']!) >= 3, 'outline is a visible boundary');
});

test('contrast holds for any source color, not just the shipped one (UI13 property)', () => {
  let seed = 11;
  for (let index = 0; index < 200; index++) {
    seed = seed * 16807 % 2147483647;
    const source = '#' + (seed % 0xffffff).toString(16).padStart(6, '0'), c = m3Colors(source);
    for (const [fg, bg] of [['on-primary', 'primary'], ['on-primary-container', 'primary-container'], ['on-surface', 'surface-container-lowest'], ['on-surface-variant', 'surface-container'], ['on-error', 'error'], ['on-success', 'success'], ['on-warning', 'warning']] as const)
      assert.ok(contrast(c[fg]!, c[bg]!) >= 4.5, `${source}: ${fg} on ${bg} ${contrast(c[fg]!, c[bg]!).toFixed(2)}`);
  }
});

test('tokens are deterministic for one source color and every value is a color', () => {
  assert.equal(m3TokenCss(), m3TokenCss(SOURCE_COLOR));
  assert.notEqual(m3TokenCss('#0b8043'), m3TokenCss());
  for (const [name, value] of Object.entries(m3Colors())) assert.match(value, /^#[0-9a-f]{6}$/, name);
});

test('the color lint finds literals but not look-alike words or marked data', () => {
  assert.deepEqual(colorLiterals('a { color: #fff; white-space: nowrap; }\nb { background: var(--md-sys-color-primary); }', 'css').map(hit => hit.line), [1]);
  assert.equal(colorLiterals('.x { white-space: nowrap; border-color: currentColor }', 'css').length, 0);
  assert.equal(colorLiterals("const c = '#b95736'; // color-literal-ok: data", 'ts').length, 0);
  assert.equal(colorLiterals("style: { background: 'rgba(0,0,0,.2)' }", 'ts').length, 1);
  assert.equal(colorLiterals('.x { border: 1px solid black; }', 'css').length, 1);
});

test('the color lint covers every color form and ignores fragments, identifiers and comments', () => {
  for (const value of ['red', 'rebeccapurple', 'oklch(0.6 0.1 250)', 'hsl(0 0% 0%)', 'color(display-p3 1 0 0)', '#abcd']) assert.equal(colorLiterals(`.x { color: ${value}; }`, 'css').length, 1, value);
  assert.equal(colorLiterals('.x { fill: url(#abc); color: currentColor; background: transparent; }', 'css').length, 0);
  assert.equal(colorLiterals('.x:not(.white) { color: var(--md-sys-color-primary); }', 'css').length, 0, 'selectors are not declarations');
  assert.equal(colorLiterals('/* old: #fff */ .x { color: var(--md-sys-color-primary); }', 'css').length, 0);
  assert.equal(colorLiterals('const white = true; const label = "red team review";', 'ts').length, 0);
  assert.equal(colorLiterals('const href = "https://example.com"; const style = { color: "#fff" };', 'ts').length, 1, 'a URL does not hide later code');
  assert.equal(colorLiterals('h(\'stop\', { stopColor: \'red\' })', 'ts').length, 1);
  assert.equal(colorLiterals('const svg = `<path fill="url(#grad)"/><stop stop-color="${tone}"/>`;', 'ts').length, 0);
  assert.equal(colorLiterals('const re = /#[0-9a-f]{6}/; const s = \'ok\';', 'ts').length, 0, 'regex literals are skipped');
  assert.equal(colorLiterals('const t = `a ${x ? \'#123456\' : \'\'} b`;', 'ts').length, 1, 'strings inside template expressions are checked');
});

test('shipped stylesheets and style code use tokens only (UI5)', () => {
  const root = new URL('../', import.meta.url);
  const css = readdirSync(new URL('public/', root)).filter(name => name.endsWith('.css')).map(name => [`public/${name}`, 'css'] as const);
  const ts = (readdirSync(new URL('src/', root), { recursive: true }) as string[]).filter(name => /\.tsx?$/.test(name) && !name.startsWith('theme')).map(name => [`src/${name}`, 'ts'] as const);
  const hits = [...css, ...ts].flatMap(([file, kind]) => colorLiterals(readFileSync(new URL(file, root), 'utf8'), kind).map(hit => `${file}:${hit.line}`));
  assert.deepEqual(hits, []);
});
