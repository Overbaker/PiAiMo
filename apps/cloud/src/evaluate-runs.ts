// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { evaluateRuns, readRecordedRuns, recordedRun } from './run-evaluation.js';

/**
 * Task 3.5 CLI: `node dist/evaluate-runs.js --database <copy of aimo.sqlite> [--baseline <bundleHash>
 * --candidate <bundleHash>] [--no-progress-turns N] [--output report.json]`. Reads recorded runs only;
 * no model is started and nothing is written to the volume.
 */
export function main(argv: string[]): string {
  const flags = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index]!; const value = argv[index + 1];
    if (!['--database', '--baseline', '--candidate', '--no-progress-turns', '--output'].includes(name) || value === undefined) throw new Error('Usage: --database PATH [--baseline HASH --candidate HASH] [--no-progress-turns N] [--output PATH]');
    flags.set(name, value);
  }
  const database = flags.get('--database');
  if (!database) throw new Error('--database is required (use a copy of the volume database).');
  const turns = flags.get('--no-progress-turns');
  const evaluation = evaluateRuns(readRecordedRuns(database).map(record => recordedRun(record)), {
    ...(turns ? { noProgressTurns: Number(turns) } : {}), baseline: flags.get('--baseline'), candidate: flags.get('--candidate'),
  });
  const text = JSON.stringify(evaluation, null, 2) + '\n';
  const output = flags.get('--output');
  if (output) writeFileSync(output, text);
  return text;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { process.stdout.write(main(process.argv.slice(2))); }
  catch (error) { process.stderr.write((error as Error).message + '\n'); process.exitCode = 1; }
}
