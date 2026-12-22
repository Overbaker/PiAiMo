// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalJson } from '../src/json.js';

test('RFC 8785 section 3.2.2 serialization example', () => {
  const input = {
    numbers: [333333333.33333329, 1E30, 4.50, 2e-3, 0.000000000000000000000000001],
    string: "\u20ac$\u000f\nA'B\"\\\\\"/",
    literals: [null, true, false],
  };
  assert.equal(canonicalJson(input), String.raw`{"literals":[null,true,false],"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27],"string":"€$\u000f\nA'B\"\\\\\"/"}`);
});

test('RFC 8785 section 3.2.3 sorts non-ASCII keys by UTF-16 code units', () => {
  const input = {
    '\u20ac': 'Euro Sign',
    '\r': 'Carriage Return',
    '\ufb33': 'Hebrew Letter Dalet With Dagesh',
    '1': 'One',
    '\ud83d\ude00': 'Emoji: Grinning Face',
    '\u0080': 'Control',
    '\u00f6': 'Latin Small Letter O With Diaeresis',
  };
  assert.equal(canonicalJson(input), String.raw`{"\r":"Carriage Return","1":"One","` + '\u0080' + String.raw`":"Control","ö":"Latin Small Letter O With Diaeresis","€":"Euro Sign","😀":"Emoji: Grinning Face","דּ":"Hebrew Letter Dalet With Dagesh"}`);
});

test('RFC 8785 sorting recurses into objects while retaining array order', () => {
  assert.equal(canonicalJson({ z: [{ b: 2, a: 1 }, 3, 1], a: { z: 0, a: 2 } }),
    '{"a":{"a":2,"z":0},"z":[{"a":1,"b":2},3,1]}');
});

const numbers = [
  ['0000000000000000', '0'],
  ['8000000000000000', '0'],
  ['0000000000000001', '5e-324'],
  ['8000000000000001', '-5e-324'],
  ['7fefffffffffffff', '1.7976931348623157e+308'],
  ['ffefffffffffffff', '-1.7976931348623157e+308'],
  ['4340000000000000', '9007199254740992'],
  ['c340000000000000', '-9007199254740992'],
  ['4430000000000000', '295147905179352830000'],
  ['44b52d02c7e14af5', '9.999999999999997e+22'],
  ['44b52d02c7e14af6', '1e+23'],
  ['44b52d02c7e14af7', '1.0000000000000001e+23'],
  ['444b1ae4d6e2ef4e', '999999999999999700000'],
  ['444b1ae4d6e2ef4f', '999999999999999900000'],
  ['444b1ae4d6e2ef50', '1e+21'],
  ['3eb0c6f7a0b5ed8c', '9.999999999999997e-7'],
  ['3eb0c6f7a0b5ed8d', '0.000001'],
] as const;

for (const [hex, expected] of numbers) {
  test('RFC 8785 Appendix B number ' + hex, () => {
    const bytes = new Uint8Array(8);
    const view = new DataView(bytes.buffer);
    view.setBigUint64(0, BigInt('0x' + hex));
    assert.equal(canonicalJson(view.getFloat64(0)), expected);
  });
}

test('RFC 8785 string escaping uses lowercase hex and short control escapes', () => {
  assert.equal(canonicalJson('\u0000\b\t\n\f\r\u001f"\\/€😀'),
    String.raw`"\u0000\b\t\n\f\r\u001f\"\\/€😀"`);
});
