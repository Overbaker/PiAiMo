// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkSource } from '../scripts/check-boundaries.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
test('dependency guard passes actual core and rejects deliberately injected runtime imports',()=>{
  execFileSync(process.execPath,[root+'scripts/check-boundaries.mjs']);
  const filename=root+'src/core/probe.ts';
  for(const source of [
    'import x from "@aimo/cloud";', 'export * from "../adapters/tripo.js";',
    'const x = import("node:fs");', 'const x = import(path);',
    'import type { Pi } from "@earendil-works/pi-coding-agent";',
    'type X = import("rhino").X;', 'fetch("https://example.test");',
  ]) assert.ok(checkSource(source,filename,root).length>0,source);
  assert.deepEqual(checkSource('import { x } from "./contracts.js";',filename,root),[]);
});
