// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import standaloneCode from 'ajv/dist/standalone/index.js';

const require = createRequire(import.meta.url);
const hash = value => 'sha256:' + createHash('sha256').update(value).digest('hex');

/** Producer definitions stay closed; only the generated consumer validators accept additions. */
export function consumerSchema(value) {
  if (Array.isArray(value)) return value.map(consumerSchema);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, key === 'additionalProperties' && child === false ? true : consumerSchema(child)]));
}

function alternativePaths(value, path = []) {
  if (!value || typeof value !== 'object') return [];
  const result = [];
  for (const [key, child] of Object.entries(value)) {
    if ((key === 'oneOf' || key === 'anyOf') && Array.isArray(child)) {
      child.forEach((_entry, index) => result.push([...path, key, String(index)]));
    }
    if (key === 'if' && child && typeof child === 'object') result.push([...path, key]);
    result.push(...alternativePaths(child, [...path, key]));
  }
  return result;
}

/** Standalone Ajv helpers name CJS requires; import their runtime objects using ESM. */
function runtimeImports(source) {
  const imports = new Map();
  const code = source.replace(/require\("([^"\n]+)"\)/g, (_match, specifier) => {
    if (!specifier.startsWith('ajv/dist/runtime/') && specifier !== 'ajv-formats/dist/formats') throw new Error('Unexpected standalone runtime module: ' + specifier);
    if (!imports.has(specifier)) imports.set(specifier, 'runtime' + imports.size);
    return imports.get(specifier);
  });
  if (/\brequire\s*\(/.test(code) || /\bnew\s+Function\s*\(/.test(code)) throw new Error('Standalone validator contains runtime code generation.');
  return [...imports].map(([specifier, name]) => `import ${name} from ${JSON.stringify(specifier + '.js')};`).join('\n') + '\n' + code;
}

export function buildStandalone(schema, protocolHash, generatorHash, webSchema) {
  const options = {
    allErrors: false, strict: false, validateFormats: true, coerceTypes: false,
    removeAdditional: false, useDefaults: false, ownProperties: true, inlineRefs: false,
    code: { source: true, esm: true, lines: true },
  };
  const strict = new Ajv2020(options); addFormats(strict); strict.addSchema(schema);
  const permissive = new Ajv2020(options); addFormats(permissive); permissive.addSchema(consumerSchema(schema));
  const definitions = Object.fromEntries(Object.keys(schema.$defs).map(name => [name, schema.$id + '#/$defs/' + name]));
  const paths = alternativePaths(schema);
  const branches = Object.fromEntries(paths.map((path, index) => ['branch_' + index, schema.$id + '#/' + path.map(segment => segment.replace(/~/g, '~0').replace(/\//g, '~1')).join('/')]));
  const header = '// @ts-nocheck\n// GENERATED Ajv standalone validators. Do not edit; npm run generate -w @aimo/contracts.\n';
  const producerSource = header + runtimeImports(standaloneCode(strict, definitions));
  const consumerSource = header + runtimeImports(standaloneCode(permissive, { ...definitions, ...branches }));
  const web = new Ajv2020(options); addFormats(web); web.addSchema(consumerSchema(webSchema));
  const webDefinitions = Object.fromEntries(Object.keys(webSchema.$defs).map(name => [name, webSchema.$id + '#/$defs/' + name]));
  const webPaths = alternativePaths(webSchema);
  const webBranches = Object.fromEntries(webPaths.map((path, index) => ['branch_' + index, webSchema.$id + '#/' + path.map(segment => segment.replace(/~/g, '~0').replace(/\//g, '~1')).join('/')]));
  const webSource = header + runtimeImports(standaloneCode(web, { ...webDefinitions, ...webBranches }));
  const provenance = {
    schemaHash: protocolHash, generatorHash,
    ajvVersion: require('ajv/package.json').version, formatsVersion: require('ajv-formats/package.json').version,
    compilerOptions: options, definitionCount: Object.keys(definitions).length, projectionBranchCount: paths.length,
    producerHash: hash(producerSource), consumerHash: hash(consumerSource),
    webConsumerHash: hash(webSource), webDefinitionCount: Object.keys(webDefinitions).length,
    webProjectionBranchCount: webPaths.length,
  };
  return {
    'producer-validators.ts': producerSource,
    'consumer-validators.ts': consumerSource,
    'web-consumer-validators.ts': webSource,
    'response-branches.ts': header + 'export const responseBranchPaths = ' + JSON.stringify(paths.map((path, index) => ({ path, name: 'branch_' + index })), null, 2) + ' as const;\n',
    'web-response-branches.ts': header + 'export const responseBranchPaths = ' + JSON.stringify(webPaths.map((path, index) => ({ path, name: 'branch_' + index })), null, 2) + ' as const;\n',
    'validator-provenance.ts': header + 'export const validatorProvenance = ' + JSON.stringify(provenance, null, 2) + ' as const;\n',
  };
}
