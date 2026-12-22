// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { ifcBuildingElements, isIfcClass, psetsFor, schemas } from '../src/index.js';
import * as web from '../src/web.js';

const catalog = JSON.parse(await readFile(new URL('../ifc/ifc4-building-elements.json', import.meta.url), 'utf8'));

test('the IFC4 catalog has unique classes, complete enum sentinels and valid common property sets', () => {
  assert.equal(catalog.ifcVersion, 'IFC4_ADD2_TC1');
  assert.ok(catalog.classes.length >= 55 && catalog.classes.length <= 65);
  assert.deepEqual(ifcBuildingElements, catalog.classes);
  const names = catalog.classes.map((entry: { name: string }) => entry.name);
  assert.equal(new Set(names).size, names.length);
  for (const entry of catalog.classes) {
    assert.match(entry.name, /^Ifc[A-Za-z0-9]+$/);
    assert.equal(isIfcClass(entry.name), true);
    assert.equal(web.isIfcClass(entry.name), true);
    assert.equal(new Set(entry.predefinedTypes).size, entry.predefinedTypes.length);
    assert.ok(entry.predefinedTypes.includes('NOTDEFINED'));
    assert.ok(entry.predefinedTypes.includes('USERDEFINED'));
    for (const value of entry.predefinedTypes) assert.match(value, /^[A-Z][A-Z0-9_]*$/);
    assert.equal(new Set(entry.psets.map((pset: { name: string }) => pset.name)).size, entry.psets.length);
    for (const pset of entry.psets) {
      assert.match(pset.name, /^Pset_[A-Za-z0-9]+$/);
      assert.ok(pset.properties.length > 0);
      assert.equal(new Set(pset.properties).size, pset.properties.length);
      for (const property of pset.properties) assert.match(property, /^[A-Za-z0-9]+$/);
    }
    assert.deepEqual(psetsFor(entry.name), entry.psets);
    assert.deepEqual(web.psetsFor(entry.name), entry.psets);
  }
  assert.deepEqual(schemas.IfcSuggestionV1.properties.objects.items.properties.ifcClass.enum, names);
});

test('IFC helpers reject unknown, inherited and case-mismatched names', () => {
  for (const value of ['IfcNotReal', 'ifccolumn', 'toString', '__proto__', '', null, 42, {}]) {
    assert.equal(isIfcClass(value), false);
    assert.equal(web.isIfcClass(value), false);
  }
  assert.deepEqual(psetsFor('IfcNotReal'), []);
  assert.deepEqual(psetsFor('toString'), []);
  assert.ok(psetsFor('IfcColumn').some(pset => pset.name === 'Pset_ColumnCommon' && pset.properties.includes('LoadBearing')));
  assert.ok(ifcBuildingElements.find(entry => entry.name === 'IfcColumn')?.predefinedTypes.includes('COLUMN'));
});
