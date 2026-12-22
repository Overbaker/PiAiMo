import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildManifest, validateManifest } from '../src/benchmarks/samples.js';

// Regenerates the versioned manifest. Changing any sample requires a new BENCHMARK_VERSION, not an in-place rewrite.
const manifest = buildManifest(), errors = validateManifest(manifest);
if (errors.length) { console.error(errors.join('\n')); process.exit(1); }
const path = fileURLToPath(new URL('../benchmarks/architectural-v1/manifest.json', import.meta.url));
writeFileSync(path, JSON.stringify(manifest, null, 2) + '\n');
console.log(`Wrote ${manifest.samples.length} samples (${manifest.hash})`);
