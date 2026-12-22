// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Test double of `AiMo.Compile.Service --gh-interface --format gh|ghx` for the browser e2e server.
// It replays facts recorded from the real offline reader (AiMo.GhArchive over GH_IO) for the exact
// sample bytes in gh-archive-facts.json and reports every other input as unreadable (exit 3), like
// the real reader does for bytes that are not a GH archive. It never derives facts from unknown bytes.
// Re-record: dotnet AiMo.Compile.Service.dll --gh-interface --format gh < <sample.gh>
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const format = process.argv[process.argv.indexOf('--format') + 1];
if (process.argv[2] !== '--gh-interface' || (format !== 'gh' && format !== 'ghx')) { process.stderr.write('usage: --gh-interface --format gh|ghx\n'); process.exit(2); }
const bytes = readFileSync(0);
const facts = JSON.parse(readFileSync(new URL('./gh-archive-facts.json', import.meta.url), 'utf8'))['sha256:' + createHash('sha256').update(bytes).digest('hex')];
if (!facts || facts.format !== format) process.exit(3);
process.stdout.write(JSON.stringify(facts));
