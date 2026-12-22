// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { compile } from 'json-schema-to-typescript';
import { buildStandalone } from './standalone.mjs';
import { webBoundary } from './web-boundary.mjs';

const root = new URL('../../../', import.meta.url);
const canonical = 'packages/contracts/protocol/';
const output = new URL('../src/generated/', import.meta.url);
const check = process.argv.includes('--check');
const names = ['schema.json', 'openapi.json', 'fixtures.json'];
const sources = {};
for (const name of names) {
  const bytes = await readFile(new URL(canonical + name, root));
  sources[name] = { bytes, value: JSON.parse(bytes.toString('utf8')), hash: 'sha256:' + createHash('sha256').update(bytes).digest('hex') };
}
const header = '// GENERATED from OpenSpec protocol/*.json. Do not edit. Run npm run generate -w @aimo/contracts.\n';
const schema = sources['schema.json'].value;
const types = await compile(schema, 'ProtocolRegistry', {
  bannerComment: header.trim(),
  cwd: fileURLToPath(new URL(canonical, root)),
  additionalProperties: false,
  enableConstEnums: false,
  unreachableDefinitions: true,
  unknownAny: true,
  format: false,
  maxItems: -1,
});
const routes = [];
for (const [path, methods] of Object.entries(sources['openapi.json'].value.paths)) {
  for (const [method, operation] of Object.entries(methods)) {
    routes.push({
      operationId: operation.operationId,
      method: method.toUpperCase(),
      path,
      requestSchema: operation['x-aimo-request-schema'],
      responseSchema: operation['x-aimo-response-schema'],
      successStatus: Number(Object.keys(operation.responses).find((code) => /^[23]\d\d$/.test(code))),
      auth: operation['x-aimo-auth'],
    });
  }
}
const webSchema = webBoundary(schema, routes, sources['openapi.json'].value);
const generatorBytes = Buffer.concat(await Promise.all([import.meta.url, new URL('./standalone.mjs', import.meta.url), new URL('./web-boundary.mjs', import.meta.url)].map(url => readFile(new URL(url)))));
const generatorHash = 'sha256:' + createHash('sha256').update(generatorBytes).digest('hex');
const ifcCatalog = JSON.parse(await readFile(new URL('../ifc/ifc4-building-elements.json', import.meta.url), 'utf8'));
const files = {
  'ifc.ts': '// GENERATED from packages/contracts/ifc/ifc4-building-elements.json. Do not edit.\n' + 'export const ifcBuildingElementsData = ' + JSON.stringify(ifcCatalog, null, 2) + ' as const;\n',
  'types.ts': types.replace(/[\t ]+$/gm, ''),
  'schema.ts': header + 'export const protocolSchema = ' + JSON.stringify(schema) + ';\n',
  'web-schema.ts': header + 'export const protocolSchema = ' + JSON.stringify(webSchema) + ';\n',
  'routes.ts': header + 'export const routeRegistry = ' + JSON.stringify(routes, null, 2) + ' as const;\nexport type RouteOperation = typeof routeRegistry[number]["operationId"];\n',
  'provenance.ts': header + 'export const protocolProvenance = ' + JSON.stringify(Object.fromEntries(names.map((name) => [name, { source: canonical + name, contentHash: sources[name].hash }])), null, 2) + ' as const;\n',
  ...buildStandalone(schema, sources['schema.json'].hash, generatorHash, webSchema),
};
await mkdir(output, { recursive: true });
for (const [name, contents] of Object.entries(files)) {
  const destination = new URL(name, output);
  if (check) {
    const actual = await readFile(destination, 'utf8').catch(() => null);
    if (actual !== contents) throw new Error('Generated protocol drift: ' + name);
  } else await writeFile(destination, contents);
}
console.log(check ? 'Generated contract sources match canonical protocol.' : 'Generated contract sources from canonical protocol.');
