// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parsers } from 'prettier/plugins/typescript';

const durable = '@earendil-works/pi-durable';
const ai = '@earendil-works/pi-ai';
const codemode = '@earendil-works/pi-codemode';
const durableValues = new Set([
  'defineExtension', 'defineTool', 'defineDoc', 'defineTask', 'section', 'hook', 'wrapTool', 'wrapSection',
  'CompactionTask', 'GenerationTask', 'ToolTask', 'configure', 'UsageDoc',
]);
const ignoredDirectories = new Set(['node_modules', 'dist', 'test', 'tests', 'fixtures', '.git']);

function contains(root, path) {
  const rel = relative(root, path);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function resolvedPath(path) {
  if (existsSync(path)) return realpathSync(path);
  const parent = dirname(path);
  return parent === path ? path : join(resolvedPath(parent), relative(parent, path));
}

function literal(node) {
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0].value.cooked;
  return undefined;
}

function dynamicNames(ancestors) {
  let index = ancestors.length - 1;
  while (['AwaitExpression', 'TSAsExpression', 'TSNonNullExpression'].includes(ancestors[index]?.type)) index -= 1;
  const parent = ancestors[index];
  if (parent?.type === 'MemberExpression') {
    const name = parent.computed ? literal(parent.property) : parent.property.name;
    if (name !== undefined) return [name];
  }
  if (parent?.type === 'VariableDeclarator' && parent.id.type === 'ObjectPattern') {
    const properties = parent.id.properties;
    if (properties.every(property => property.type === 'Property' && !property.computed)) {
      return properties.map(property => property.key.name ?? property.key.value);
    }
  }
  return ['*'];
}

function imports(source) {
  const ast = parsers.typescript.parse(source);
  const found = [];
  function visit(node, ancestors) {
    if (!node || typeof node !== 'object') return;
    if (['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration'].includes(node.type) && node.source) {
      const typeOnly = node.importKind === 'type' || node.exportKind === 'type';
      const bindings = node.specifiers?.map(specifier => ({
        name: specifier.imported?.name ?? specifier.imported?.value ?? specifier.local?.name ?? '*',
        typeOnly: typeOnly || specifier.importKind === 'type' || specifier.exportKind === 'type',
      })) ?? [];
      if (node.type === 'ExportAllDeclaration' || bindings.length === 0) bindings.push({ name: '*', typeOnly });
      for (const binding of node.specifiers ?? []) {
        if (['ImportDefaultSpecifier', 'ImportNamespaceSpecifier', 'ExportNamespaceSpecifier'].includes(binding.type)) {
          bindings[node.specifiers.indexOf(binding)].name = '*';
        }
      }
      found.push({ node, specifier: literal(node.source), bindings });
    } else if (node.type === 'ImportExpression') {
      found.push({
        node, specifier: literal(node.source),
        bindings: dynamicNames(ancestors).map(name => ({ name, typeOnly: false })),
      });
    } else if (node.type === 'TSImportType') {
      found.push({ node, specifier: literal(node.source), bindings: [{ name: '*', typeOnly: true }] });
    } else if (node.type === 'TSImportEqualsDeclaration' && node.moduleReference.type === 'TSExternalModuleReference') {
      found.push({
        node, specifier: literal(node.moduleReference.expression), bindings: [{ name: '*', typeOnly: node.importKind === 'type' }],
      });
    } else if (node.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === 'require') {
      found.push({ node, specifier: literal(node.arguments[0]), bindings: [{ name: '*', typeOnly: false }] });
    }
    for (const [key, value] of Object.entries(node)) {
      if (['loc', 'range', 'comments', 'tokens'].includes(key)) continue;
      if (Array.isArray(value)) value.forEach(child => visit(child, [...ancestors, node]));
      else if (value && typeof value === 'object') visit(value, [...ancestors, node]);
    }
  }
  visit(ast, []);
  return found;
}

function violation(packageRoot, file, core, entry) {
  const { specifier, bindings } = entry;
  if (specifier === undefined) return 'computed module specifier cannot be checked';
  if (specifier.startsWith('.')) {
    const target = resolvedPath(resolve(dirname(file), specifier));
    if (!contains(packageRoot, target)) return 'relative import escapes the extension package';
    if (relative(packageRoot, target).split(sep).some(part => ignoredDirectories.has(part)) ||
        /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(target)) return 'relative import bypasses the package allow-list';
    return undefined;
  }
  if (specifier === '@aimo/host-api') return undefined;
  if (/^@aimo\/ext-/.test(specifier)) return 'imports between extension packages are forbidden';
  if (specifier === durable) {
    const rejected = bindings.filter(binding => !binding.typeOnly && !durableValues.has(binding.name));
    return rejected.length ? `forbidden Pi Durable value import: ${rejected.map(binding => binding.name).join(', ')}` : undefined;
  }
  if (core && specifier === ai) {
    return bindings.every(binding => binding.name === 'validateToolArguments')
      ? undefined : 'core may import only validateToolArguments from Pi AI';
  }
  if (core && specifier === codemode) return undefined;
  return 'module is outside the extension import allow-list';
}

export function checkExtensionBoundaries(root = resolve(import.meta.dirname, '..')) {
  root = resolve(root);
  const failures = [];
  const packagesRoot = join(root, 'packages');
  for (const entry of readdirSync(packagesRoot, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.name.startsWith('ext-')) continue;
    const packageRoot = join(packagesRoot, entry.name);
    if (entry.isSymbolicLink()) {
      failures.push(`${relative(root, packageRoot)}: extension package must not be a symlink`);
      continue;
    }
    if (!entry.isDirectory()) continue;
    function scan(directory) {
      for (const child of readdirSync(directory, { withFileTypes: true })) {
        if (ignoredDirectories.has(child.name)) continue;
        const file = join(directory, child.name);
        if (child.isSymbolicLink()) {
          failures.push(`${relative(root, file)}: extension source must not be a symlink`);
        } else if (child.isDirectory()) scan(file);
        else if (/\.(?:[cm]?[jt]sx?)$/.test(child.name) && !/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(child.name)) {
          try {
            for (const imported of imports(readFileSync(file, 'utf8'))) {
              const reason = violation(packageRoot, file, entry.name === 'ext-aimo-core', imported);
              if (reason) failures.push(`${relative(root, file)}:${imported.node.loc.start.line}: ${JSON.stringify(imported.specifier ?? '<computed>')}: ${reason}`);
            }
          } catch (error) {
            failures.push(`${relative(root, file)}: cannot parse source: ${error.message}`);
          }
        }
      }
    }
    scan(packageRoot);
  }
  for (const entry of readdirSync(packagesRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    for (const area of ['test', 'tests']) {
      const directory = join(packagesRoot, entry.name, area);
      if (!existsSync(directory)) continue;
      const scanTests = path => {
        for (const child of readdirSync(path, { withFileTypes: true })) {
          if (['node_modules', 'dist', '.git'].includes(child.name)) continue;
          const file = join(path, child.name);
          if (child.isDirectory()) scanTests(file);
          else if (/\.[cm]?[jt]sx?$/.test(child.name)) {
            try {
              for (const imported of imports(readFileSync(file, 'utf8'))) {
                const specifier = imported.specifier ?? '';
                const target = specifier.startsWith('.') ? resolvedPath(resolve(dirname(file), specifier)) : undefined;
                if (/^@aimo\/(?:cloud|web|connector)(?:\/|$)/.test(specifier) || (target && contains(join(root, 'apps'), target))) {
                  failures.push(`${relative(root, file)}:${imported.node.loc.start.line}: ${JSON.stringify(specifier)}: package tests must not import applications`);
                }
              }
            } catch (error) { failures.push(`${relative(root, file)}: cannot parse source: ${error.message}`); }
          }
        }
      };
      scanTests(directory);
    }
  }
  for (const area of ['src', 'test']) {
    const directory = join(root, 'apps/cloud', area);
    if (!existsSync(directory)) continue;
    const scanCloud = path => {
      for (const child of readdirSync(path, { withFileTypes: true })) {
        if (['node_modules', 'dist', '.git'].includes(child.name)) continue;
        const file = join(path, child.name);
        if (child.isDirectory()) scanCloud(file);
        else if (/\.[cm]?[jt]sx?$/.test(child.name)) {
          try {
            for (const entry of imports(readFileSync(file, 'utf8'))) {
              const specifier = entry.specifier ?? '';
              if (/^@earendil-works\/(?:pi-durable|chord)(?:\/|$)/.test(specifier)
                || /(?:^|[/\\])node_modules(?:[/\\]|$)/.test(specifier)) {
                failures.push(`${relative(root, file)}:${entry.node.loc.start.line}: ${JSON.stringify(specifier)}: Pi 1.1.0 belongs in @aimo/durable-host`);
              }
            }
          } catch (error) { failures.push(`${relative(root, file)}: cannot parse source: ${error.message}`); }
        }
      }
    };
    scanCloud(directory);
  }
  return failures;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const failures = checkExtensionBoundaries(process.argv[2]);
  if (failures.length) {
    process.stderr.write(`FAIL: Extension import boundaries (${failures.length} violations).\n${failures.join('\n')}\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write('Extension import boundaries passed.\n');
  }
}
