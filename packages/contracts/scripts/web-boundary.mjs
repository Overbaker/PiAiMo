// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
const artifactSchemas = ['ParameterProgram', 'ModelMetricsDocument', 'ViewCaptureRecord', 'CapturePasteRequest', 'CapturePasteResponse', 'IfcSuggestionV1', 'LocalTransferProof'];

export function webBoundary(schema, routes, openapi) {
  const roots = new Set(artifactSchemas);
  for (const route of routes) {
    if (route.auth === 'pairingCode') continue;
    for (const name of [route.requestSchema, route.responseSchema]) {
      if (name && name !== 'binary') roots.add(name);
    }
    for (const response of Object.values(openapi.paths[route.path][route.method.toLowerCase()].responses)) {
      for (const media of Object.values(response.content ?? {})) {
        const reference = media.schema?.$ref;
        if (reference?.startsWith('./schema.json#/$defs/')) roots.add(reference.split('/').at(-1));
      }
    }
  }
  const reachable = new Set();
  function visit(value) {
    if (!value || typeof value !== 'object') return;
    if (typeof value.$ref === 'string') {
      if (!value.$ref.startsWith('#/$defs/')) throw new Error('Unsupported web schema reference: ' + value.$ref);
      const name = value.$ref.slice('#/$defs/'.length);
      if (!schema.$defs[name]) throw new Error('Unknown web schema: ' + name);
      if (reachable.has(name)) return;
      reachable.add(name);
      visit(schema.$defs[name]);
    }
    for (const child of Object.values(value)) visit(child);
  }
  for (const name of roots) visit({ $ref: '#/$defs/' + name });
  return {
    ...schema,
    properties: Object.fromEntries(Object.entries(schema.properties).filter(([name]) => reachable.has(name))),
    $defs: Object.fromEntries(Object.entries(schema.$defs).filter(([name]) => reachable.has(name))),
  };
}
