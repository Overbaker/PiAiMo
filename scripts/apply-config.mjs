// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Writes the constants of piaimo.config.json into the web app, the Connector and the C# projects.
// Usage: node scripts/apply-config.mjs [--check]
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const config = JSON.parse(readFileSync(join(root, 'piaimo.config.json'), 'utf8'));
const cloud = new URL(config.cloudUrl);
if (cloud.protocol !== 'https:' || cloud.origin !== config.cloudUrl) throw new Error('cloudUrl must be an HTTPS origin without a path or trailing slash.');
const repository = /^https:\/\/github\.com\/([A-Za-z0-9-]+\/[A-Za-z0-9._-]+)$/.exec(config.updateRepository);
if (!repository) throw new Error('updateRepository must look like https://github.com/owner/name.');

const header = '// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd\n// SPDX-License-Identifier: Apache-2.0\n// Generated from piaimo.config.json by scripts/apply-config.mjs. Do not edit.\n';
const typescript = header + `export const CLOUD_URL = '${config.cloudUrl}';\nexport const UPDATE_REPOSITORY = '${config.updateRepository}';\n`;
const outputs = {
  'apps/connector/src/product-config.ts': typescript,
  'apps/web/src/product-config.ts': typescript,
  'AiMo.Common/ProductConfig.cs': header + `namespace AiMo.Common
{
    internal static class ProductConfig
    {
        internal const string CloudUrl = "${config.cloudUrl}";
        internal const string UpdateRepository = "${config.updateRepository}";
        internal const string UpdateApi = "https://api.github.com/repos/${repository[1]}/releases";
    }
}
`,
};
let stale = false;
for (const [path, text] of Object.entries(outputs)) {
  const file = join(root, path);
  let current = null;
  try { current = readFileSync(file, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (current === text) continue;
  if (process.argv.includes('--check')) { stale = true; console.error(path + ' is stale. Run npm run config:apply.'); }
  else { writeFileSync(file, text); console.log('Wrote ' + path); }
}
if (stale) process.exitCode = 1;
