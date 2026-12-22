// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync, readdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createScanner, SyntaxKind } from 'typescript/unstable/ast';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
function files(path) { return readdirSync(path, { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(resolve(path,e.name)) : e.name.endsWith('.ts') ? [resolve(path,e.name)] : []); }
export function checkSource(text, filename, base = root) {
  const errors = [], tokens = [], scanner = createScanner(true);
  scanner.setText(text);
  for (let kind = scanner.scan(); kind !== SyntaxKind.EndOfFile; kind = scanner.scan()) tokens.push({kind,text:scanner.getTokenText(),value:scanner.getTokenValue()});
  const specifier = token => {
    if (!token || token.kind !== SyntaxKind.StringLiteral) { errors.push('nonliteral module loading'); return; }
    const name = token.value, target = resolve(dirname(filename),name);
    if (!name.startsWith('.') || !target.startsWith(resolve(base,'src/core') + '/')) errors.push(`forbidden core import: ${name}`);
  };
  for (let i=0; i<tokens.length; i++) {
    const token=tokens[i];
    if (token.kind === SyntaxKind.FromKeyword) specifier(tokens[i+1]);
    if (token.kind === SyntaxKind.ImportKeyword) {
      if (tokens[i+1]?.kind === SyntaxKind.StringLiteral) specifier(tokens[i+1]);
      if (tokens[i+1]?.kind === SyntaxKind.OpenParenToken) specifier(tokens[i+2]);
    }
    if (token.kind === SyntaxKind.Identifier && ['process','global','require','fetch','eval','Function'].includes(token.value)) errors.push(`ambient runtime dependency: ${token.value}`);
  }
  return errors;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const errors = files(resolve(root,'src/core')).flatMap(file => checkSource(readFileSync(file,'utf8'),file).map(e => `${file}: ${e}`));
  if (errors.length) { console.error(errors.join('\n')); process.exitCode = 1; }
  else console.log('Hybrid core boundary check passed');
}
