// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// The narrow viewport can wrap the toolbar into the selection panel's rectangle.
// Their shared stacking context must keep the device/turn controls clickable.
test('the toolbar sits above the selection rail when their rectangles overlap', () => {
  const css = readFileSync(new URL('../public/design-canvas.css', import.meta.url), 'utf8');
  const layer = (selector: string) => {
    const start = css.indexOf(`${selector} {`);
    assert.ok(start >= 0);
    const block = css.slice(start, css.indexOf('}', start));
    const match = block.match(/z-index:\s*(\d+)/);
    assert.ok(match, `${selector} declares its stacking layer`);
    return Number(match[1]);
  };
  assert.ok(layer('.design-toolbar') > layer('.design-left-rail'));
});

// The log entry shares the rail with selection actions and must reserve its own space.
