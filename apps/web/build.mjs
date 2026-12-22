// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { build } from 'esbuild';
import { mkdir, copyFile, cp, writeFile, rm, readdir, readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const at = path => fileURLToPath(new URL(path, import.meta.url));
// Chunk names are content hashes; clearing them keeps only this build's assets.
await rm(new URL('./dist/assets/', import.meta.url), { recursive: true, force: true });
await mkdir(new URL('./dist/', import.meta.url), { recursive: true });
await mkdir(new URL('./dist/licenses/', import.meta.url), { recursive: true });
await copyFile(new URL('../../node_modules/monaco-editor/LICENSE', import.meta.url), new URL('./dist/licenses/monaco-editor.txt', import.meta.url));
await copyFile(new URL('../../node_modules/elkjs/lib/elk-worker.min.js', import.meta.url), new URL('./dist/elk-layout-engine.js', import.meta.url));
await build({ entryPoints: { 'local-draft-worker': fileURLToPath(new URL('./src/local-drafts/worker.ts', import.meta.url)), app: fileURLToPath(new URL('./src/app.ts', import.meta.url)), 'source-editor': fileURLToPath(new URL('./src/source-editor.ts', import.meta.url)), 'source-editor-worker': fileURLToPath(new URL('./src/source-editor-worker.ts', import.meta.url)), 'design-layout-worker': fileURLToPath(new URL('./src/design-canvas/layout-worker.ts', import.meta.url)), 'model-decoders/meshopt-worker': fileURLToPath(new URL('./src/meshopt-worker.ts', import.meta.url)) }, bundle: true, splitting: true, format: 'esm', platform: 'browser', target: ['es2022'], banner: { js: '/*! PiAiMo | Copyright 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd | Apache-2.0 | https://github.com/Overbaker/PiAiMo */' }, outdir: fileURLToPath(new URL('./dist/', import.meta.url)), chunkNames: 'assets/[name]-[hash]', minify: true, sourcemap: true, jsx: 'automatic', loader: { '.ttf': 'file' } });
// Component styles may only use generated tokens (UI5); the build fails on any color literal.
const lintModule = at('./dist/.color-lint.mjs');
await build({ entryPoints: [at('./src/theme/color-lint.ts')], bundle: true, format: 'esm', platform: 'node', outfile: lintModule, logLevel: 'error' });
const { colorLiterals } = await import(lintModule + '?' + Date.now()); await rm(lintModule);
const styled = [...(await readdir(at('./public'))).filter(name => name.endsWith('.css')).map(name => at('./public/' + name)), ...(await readdir(at('./src'), { recursive: true })).filter(name => /\.tsx?$/.test(name) && !name.startsWith('theme')).map(name => at('./src/' + name))];
const violations = (await Promise.all(styled.map(async file => colorLiterals(await readFile(file, 'utf8'), file.endsWith('.css') ? 'css' : 'ts').map(hit => `${file}:${hit.line}: ${hit.text.slice(0, 120)}`)))).flat();
if (violations.length) throw new Error(`Color literals must be --md-sys-* tokens:\n${violations.join('\n')}`);
// Color tokens are generated from one source color at build time; the runtime never ships the color library.
const tokenModule = at('./dist/.m3-tokens.mjs');
await build({ entryPoints: [at('./src/theme/m3-tokens.ts')], bundle: true, format: 'esm', platform: 'node', outfile: tokenModule, logLevel: 'error' });
await writeFile(at('./dist/m3-tokens.css'), (await import(tokenModule + '?' + Date.now())).m3TokenCss());
await rm(tokenModule);
execFileSync(process.execPath, [join(dirname(createRequire(import.meta.url).resolve('@tailwindcss/cli/package.json')), 'dist/index.mjs'), '-i', at('./public/tailwind.css'), '-o', at('./dist/tailwind.css'), '--minify'], { stdio: ['ignore', 'ignore', 'inherit'] });
for (const file of ['index.html', 'styles.css', 'responsive.css']) await copyFile(new URL('./public/' + file, import.meta.url), new URL('./dist/' + file, import.meta.url));
await copyFile(new URL('./public/design-canvas.css', import.meta.url), new URL('./dist/design-canvas.css', import.meta.url));
await cp(new URL('./public/canvas-tutorial/', import.meta.url), new URL('./dist/canvas-tutorial/', import.meta.url), { recursive: true });
await copyFile(new URL('../../node_modules/@xyflow/react/dist/style.css', import.meta.url), new URL('./dist/design-canvas-vendor.css', import.meta.url));
const pdfRoot = new URL('../../node_modules/pdfjs-dist/', import.meta.url);
await mkdir(new URL('./dist/pdf/', import.meta.url), { recursive: true });
await copyFile(new URL('build/pdf.worker.min.mjs', pdfRoot), new URL('./dist/pdf/pdf.worker.min.mjs', import.meta.url));
for (const directory of ['cmaps', 'standard_fonts', 'wasm']) await cp(new URL(directory, pdfRoot), new URL('./dist/pdf/' + directory, import.meta.url), { recursive: true });
await cp(new URL('../../node_modules/three/examples/jsm/libs/draco/', import.meta.url), new URL('./dist/model-decoders/', import.meta.url), { recursive: true });
console.log('AiMo web built to apps/web/dist.');
