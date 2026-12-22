// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectRhinoCode } from '../src/rhino-code-validation.js';

test('Rhino GH symbols route to native GH operations or GhCode', () => {
  for (const source of ['using Grasshopper.Kernel;', 'using G = global::GH_IO.Serialization;',
    'global using Grasshopper.Kernel;', 'global::Grasshopper.Instances.ActiveCanvas;',
    'using static Grasshopper.Instances;', 'using @Grasshopper.Kernel;',
    'using Gr\\u0061sshopper.Kernel;', 'var s = $"{global::Grasshopper.Instances.ActiveCanvas}";']) {
    const result = inspectRhinoCode(source);
    assert.equal(result.code, 'gh_types_in_rhino_lane', source);
    assert.match(result.message!, /GH native operations.*GhCode/);
  }
});

test('comments and string spellings are not GH symbol use; reflection warns only', () => {
  for (const source of ['// using Grasshopper.Kernel;\nPrint("ok");', '/* GH_IO.Serialization */',
    'Print("Grasshopper.Instances");', 'Print(@"Grasshopper.""Kernel");',
    'Print("""Grasshopper.Kernel""");', "var c = '\"';"]) {
    assert.deepEqual(inspectRhinoCode(source), { warnings: [] }, source);
  }
  for (const source of ['Type.GetType("Grasshopper.Kernel.GH_Document, Grasshopper");',
    'assembly.GetType(@"Grasshopper.Instances");',
    'AppDomain.CurrentDomain.GetAssemblies().First(a => a.GetName().Name == "Grasshopper");']) {
    const result = inspectRhinoCode(source);
    assert.equal(result.code, undefined);
    assert.equal(result.warnings.length, 1);
  }
  assert.deepEqual(inspectRhinoCode('// Type.GetType("Grasshopper.Kernel");'), { warnings: [] });
});

test('seeded lexer property: trivia does not hide names; inert text never blocks', () => {
  let seed = 0x13b;
  const pick = <T>(items: T[]): T => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return items[seed % items.length]!; };
  for (let i = 0; i < 300; i++) {
    const root = pick(['Grasshopper', 'GH_IO']);
    const gap = pick([' ', '\n', '/* ignored " */', '// ignored\n']);
    const symbol = `${root}${gap}.${gap}Kernel`;
    assert.equal(inspectRhinoCode(`using X = ${symbol};`).code, 'gh_types_in_rhino_lane');
    for (const inert of [`/* ${symbol} */`, JSON.stringify(symbol), `@"${symbol.replaceAll('"', '""')}"`, `"""\n${symbol}\n"""`]) {
      assert.equal(inspectRhinoCode(inert).code, undefined, inert);
    }
  }
});

test('namespace aliases route; interpolation format strings remain inert', () => {
  assert.equal(inspectRhinoCode('using G = Grasshopper;').code, 'gh_types_in_rhino_lane');
  assert.equal(inspectRhinoCode('using G = GH_IO;').code, 'gh_types_in_rhino_lane');
  assert.deepEqual(inspectRhinoCode('Print($"{value:Grasshopper.Kernel}");'), { warnings: [] });
  assert.deepEqual(inspectRhinoCode('Print($"{(value ? 1 : 2):GH_IO.Kernel}");'), { warnings: [] });
  assert.equal(inspectRhinoCode('Print($$"""{{Grasshopper.Instances}}""");').code, undefined);
  assert.equal(inspectRhinoCode('Print($"{global::Grasshopper.Instances}");').code, 'gh_types_in_rhino_lane');
});

test('local identifiers and inactive preprocessor regions are not GH namespace references', () => {
  for (const source of [
    'int GH_Count = 1; Print(GH_Count);',
    'var Grasshopper = new { X = 1 }; Print(Grasshopper.X);',
    'var GH_IO = new { X = 1 }; Print(GH_IO.X);',
    'using Grasshopper = Rhino.Geometry; var p = new Grasshopper.Point3d();',
    '#if false\nusing Grasshopper.Kernel;\n#endif\nPrint(1);',
    '#define ACTIVE\n#if ACTIVE && !false\nPrint(1);\n#elif true\nusing GH_IO.Serialization;\n#else\nGrasshopper.Instances.ActiveCanvas;\n#endif',
    'var s = """\n#if true\nGrasshopper.Kernel\n#endif\n""";',
    '#region Grasshopper.Kernel\nPrint(1);\n#endregion',
  ]) assert.equal(inspectRhinoCode(source).code, undefined, source);
  for (const source of ['#if false\nPrint(1);\n#else\nusing Grasshopper.Kernel;\n#endif',
    '#define GH\n#if GH == true\nusing G = global::GH_IO.Serialization;\n#endif',
    'var Grasshopper = new { X = 1 }; global::Grasshopper.Instances.ActiveCanvas;']) {
    assert.equal(inspectRhinoCode(source).code, 'gh_types_in_rhino_lane', source);
  }
});

test('seeded PBT: valid Rhino locals never refuse; active GH namespace uses always refuse', () => {
  let seed = 0x20261005;
  const next = () => seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  for (let n = 0; n < 500; n++) {
    const name = ['GH_Count', 'GH_Document', 'GH_Value', 'GrasshopperCount'][next() % 4]! + n;
    const root = next() % 2 ? 'Grasshopper' : 'GH_IO';
    const gap = [' ', '/* trivia */', '\n'][next() % 3]!;
    const valid = `int ${name} = ${next() % 100}; Print(${name}); { var ${root} = new { X = 1 }; Print(${root}.X); }`;
    assert.equal(inspectRhinoCode(valid).code, undefined, valid);
    const namespace = `${root}${gap}.${gap}${root === 'GH_IO' ? 'Serialization' : 'Kernel'}`;
    const gh = [`using Alias${n} = global::${namespace};`, `using ${namespace};`, `global::${namespace}.SomeType value;`][next() % 3]!;
    assert.equal(inspectRhinoCode(gh).code, 'gh_types_in_rhino_lane', gh);
    assert.equal(inspectRhinoCode(`#if false\n${gh}\n#endif\n${valid}`).code, undefined);
  }
});

// Bare names are intentionally delegated to the host compiler; they may be user-defined types.
test('bare GH-prefixed identifiers stay with the authoritative host compiler', () => {
  assert.equal(inspectRhinoCode('GH_Document doc;').code, undefined);
});

test('bare member syntax is delegated to compile checking regardless of parameter or local names', () => {
  for (const root of ['Grasshopper', 'GH_IO']) {
    const use = `${root}.Instances.ActiveCanvas`;
    const bodies = [
      `void F(dynamic ${root}) { Print(${root}.X); }`,
      `object F(dynamic ${root}) => ${root}.X;`,
      `var f = (dynamic ${root}) => ${root}.X;`,
      `var f = (${root}) => { return ${root}.X; };`,
      `var f = ${root} => ${root}.X;`,
      `void Outer() { void Local(dynamic ${root}) { Print(${root}.X); } }`,
      `class C { object F(dynamic ${root}) => ${root}.X; }`,
    ];
    for (const body of bodies) {
      assert.equal(inspectRhinoCode(body).code, undefined, body);
      assert.equal(inspectRhinoCode(`${body} Print(${use});`).code, undefined, body);
    }
    assert.equal(inspectRhinoCode(`Call(${root} => ${root}.X, () => ${use});`).code, undefined);
    assert.equal(inspectRhinoCode(`object F(dynamic ${root}) => ${root}.X; object G() => ${use};`).code, undefined);
  }
});

test('seeded PBT: bare forms go to the compiler; explicit global forms always refuse', () => {
  let seed = 0x602021;
  const next = () => seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  for (let i = 0; i < 400; i++) {
    const root = next() % 2 ? 'Grasshopper' : 'GH_IO';
    const declaration = [
      `void F${i}(int ${root}) { Print(${root}); }`,
      `int F${i}(int ${root}) => ${root};`,
      `var f${i} = (int ${root}) => ${root};`,
      `var f${i} = ${root} => ${root}.X;`,
    ][next() % 4]!;
    const gap = [' ', '\n', '/* boundary */'][next() % 3]!;
    assert.equal(inspectRhinoCode(declaration).code, undefined);
    assert.equal(inspectRhinoCode(`${declaration}${gap}${root}.Kernel.SomeType value;`).code, undefined);
    assert.equal(inspectRhinoCode(`${declaration}${gap}global::${root}.Kernel.SomeType value;`).code, 'gh_types_in_rhino_lane');
  }
});


test('static lambdas, constructor initializers and bare GH members are compile-check responsibility', () => {
  for (const source of [
    'Grasshopper.Instances.ActiveCanvas;',
    'var f = static Grasshopper => Grasshopper.X;',
    'var f = static (dynamic Grasshopper) => Grasshopper.X;',
    'class C : B { C(dynamic Grasshopper) : base(Grasshopper.X) {} }',
    'class C(dynamic Grasshopper) : B(Grasshopper.X) {}',
    'var Grasshopper = new { X = 1 }; object @using; @using = Grasshopper.X;',
    'using Grasshopper = Rhino.Geometry; new Grasshopper.Point3d();',
  ]) assert.equal(inspectRhinoCode(source).code, undefined, source);
  for (const source of ['using Grasshopper.Kernel;', 'using static GH_IO.Serialization.SomeType;',
    'using X = GH_IO;', 'global using X = global::Grasshopper.Kernel;',
    'global::Grasshopper.Instances.ActiveCanvas;', 'global::GH_IO.Serialization.SomeType value;']) {
    assert.equal(inspectRhinoCode(source).code, 'gh_types_in_rhino_lane', source);
    assert.equal(inspectRhinoCode(`#if false\n${source}\n#endif`).code, undefined);
  }
});
