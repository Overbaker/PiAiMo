#!/usr/bin/env node
// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Lists interface source lines with Chinese characters outside copy tables, so new copy goes through pick().
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

export const webRoot = fileURLToPath(new URL('..', import.meta.url));
// Han ideographs plus CJK punctuation (「」，。；：！？ and friends), which slip into English copy just as easily.
const HAN = /[\p{Script=Han}\u3000-\u303F\uFF01-\uFF0F\uFF1A-\uFF1F]/u;
/** Copy tables: `*.text.ts(x)`, `*-text.ts(x)` and `messages.ts(x)`. */
export const isCopyTable = (file) => /(?:\.text|-text|(?:^|\/)messages)\.tsx?$/.test(file);

export function sourceFiles(dir = join(webRoot, 'src')) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts') ? [relative(webRoot, path).replaceAll('\\', '/')] : [];
  });
}

/** Lines that need migration; a line may opt out with a `han-allow:` comment naming why the literal is not interface copy. */
export function hanViolations(files = sourceFiles()) {
  return files.filter((file) => !isCopyTable(file)).flatMap((file) =>
    readFileSync(join(webRoot, file), 'utf8').split('\n').flatMap((text, index) =>
      HAN.test(text) && !text.includes('han-allow:') ? [{ file, line: index + 1, text: text.trim() }] : []));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2).map((path) => relative(webRoot, join(process.cwd(), path)).replaceAll('\\', '/'));
  const files = args.length ? sourceFiles().filter((file) => args.some((arg) => file === arg || file.startsWith(arg.replace(/\/?$/, '/')))) : sourceFiles();
  const found = hanViolations(files);
  for (const { file, line, text } of found) console.log(`${file}:${line}: ${text}`);
  console.log(`${found.length} line(s) in ${new Set(found.map((v) => v.file)).size} file(s)`);
  process.exitCode = found.length ? 1 : 0;
}
