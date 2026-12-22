// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tutorialSteps, TUTORIAL_CLIP_SPEED, TUTORIAL_MAX_CLIP_MS } from '../src/ui/landing/tutorial-steps.js';
import { tutorialCamera } from '../src/ui/landing/tutorial-focus.js';
const recording = JSON.parse(readFileSync(new URL('../public/tutorials/canvas-loop.dom.json', import.meta.url), 'utf8'));

test('every major step starts at its first operation and every operation has a concrete target', () => {
  const steps = tutorialSteps(recording, 'zh');
  assert.equal(steps.length, 5);
  assert.deepEqual(steps.map(step => step.defaultTip), [0, 0, 0, 0, 0]);
  assert.deepEqual(steps.map(step => step.tips[0]!.id), ['workspace-right-click', 'describe', 'capture-button', 'make-constraint', 'describe-revision']);
  for (const step of steps) for (const operation of step.tips) {
    assert.ok(operation.target.selector || operation.target.point, operation.id);
    assert.ok(operation.at > 0 && operation.at < recording.duration);
    assert.ok(operation.clip.end > operation.clip.start && operation.clip.end < recording.duration);
    assert.ok((operation.clip.end - operation.clip.start) / TUTORIAL_CLIP_SPEED <= TUTORIAL_MAX_CLIP_MS);
  }
  assert.ok(steps[2]!.tips.some(tip => tip.keys.join('+') === 'Ctrl+V'));
  assert.ok(steps[3]!.tips.some(tip => tip.id === 'save-constraint'));
});

test('focus enlarges a control while overview preserves the complete source viewport', () => {
  const target = { x: 970, y: 835, width: 32, height: 32 };
  for (const [width, height] of [[940, 520], [340, 300]]) {
    const focused = tutorialCamera(width!, height!, target, false);
    const full = tutorialCamera(width!, height!, target, true);
    assert.ok(focused.scale > full.scale);
    const x = target.x * focused.scale + focused.x, y = target.y * focused.scale + focused.y;
    assert.ok(x >= 0 && y >= 0);
    assert.ok(x + target.width * focused.scale <= width!);
    assert.ok(y + target.height * focused.scale <= height!);
    assert.ok(full.x >= 0 && full.y >= 0);
    assert.ok(full.x + 1440 * full.scale <= width! + 0.001);
    assert.ok(full.y + 900 * full.scale <= height! + 0.001);
  }
});

test('missing capture cues fail explicitly; translation does not change action order', () => {
  assert.throws(() => tutorialSteps({ duration: recording.duration, cues: [] }, 'zh'), /Missing tutorial cue/);
  const ids = (language: 'zh' | 'en') => tutorialSteps(recording, language).flatMap(step => step.tips.map(tip => tip.id));
  assert.deepEqual(ids('en'), ids('zh'));
});

// Concepts get deliberate reading time; chapter boundaries remain continuous.
test('narration covers every chapter without gaps and gives capture its own pacing', async () => {
  const { tutorialNarration, narrationAt } = await import('../src/ui/landing/tutorial-narration.js');
  const steps = tutorialSteps(recording, 'zh');
  const durations = steps.map(step => {
    const beats = tutorialNarration(step, recording.cues, 'zh');
    assert.equal(beats[0]!.start, step.clip!.start);
    assert.equal(beats.at(-1)!.end, step.clip!.end);
    beats.forEach((beat, index) => {
      assert.ok(beat.end > beat.start);
      assert.ok(beat.durationMs >= 3000 && beat.durationMs <= 8000);
      if (index) assert.equal(beat.start, beats[index - 1]!.end);
      assert.equal(narrationAt(beats, beat.start), beat);
    });
    assert.equal(narrationAt(beats, step.clip!.end), beats.at(-1));
    return beats.reduce((total, beat) => total + beat.durationMs, 0);
  });
  assert.deepEqual(durations, [12000, 8000, 26000, 18000, 8000]);
});
