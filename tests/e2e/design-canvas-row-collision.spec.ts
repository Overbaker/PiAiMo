// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { expect, test, type Page } from '@playwright/test';
import { workspace } from './canvas-helpers.js';
import { cardMenu, openAttentionFolds, selectCard, settledTurns, submitIntent, uploadThroughBrowser } from './workflow-helpers.js';
import { scenarioPng } from './scenario-assets.js';

// row-collision: a new turn never lands on a card the canvas shows (owner, 2026-10-15).
const taskCards = (page: Page) => page.locator('.react-flow__node:not(.stage-strip-node) .design-resource-card.kind-task');

/** Pairs of shown canvas nodes whose boxes intersect; group boxes contain their cards and are left out. */
async function overlaps(page: Page): Promise<string[]> {
  return page.locator('.react-flow__nodes').evaluate(root => {
    const boxes = [...root.querySelectorAll<HTMLElement>(':scope > .react-flow__node')].flatMap(node => {
      const style = getComputedStyle(node), rect = node.getBoundingClientRect();
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0 || rect.width < 1 || rect.height < 1) return [];
      if (node.querySelector('.design-group-box') || node.classList.contains('react-flow__node-group')) return [];
      return [{ id: node.dataset.id ?? '?', rect }];
    });
    const pairs: string[] = [];
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]!.rect, b = boxes[j]!.rect;
      if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) pairs.push(`${boxes[i]!.id} × ${boxes[j]!.id}`);
    }
    return pairs;
  });
}
const noOverlap = async (page: Page, when: string) => expect.poll(() => overlaps(page), { message: when, timeout: 10_000 }).toEqual([]);

test('turns, a branch and a free upload never overlap, at each finished turn, with folds and after reload', async ({ page }) => {
  await workspace(page, 'Row collision');
  await submitIntent(page, '[E2E:no-file] 第一轮：体量');
  await settledTurns(page, 1, taskCards(page));
  await noOverlap(page, 'after turn 1');

  await selectCard(taskCards(page).first());
  await submitIntent(page, '[E2E:no-file] 第二轮：立面');
  await settledTurns(page, 2, taskCards(page));
  await noOverlap(page, 'after turn 2');

  await selectCard(taskCards(page).first());
  await cardMenu(page, taskCards(page).first(), '新方向');
  const branch = page.getByRole('dialog', { name: '新方向', exact: true });
  await branch.getByLabel('说', { exact: true }).fill('[E2E:no-file] 分支：退台');
  await branch.getByRole('button', { name: '确认', exact: true }).click();
  await settledTurns(page, 3, taskCards(page));
  await noOverlap(page, 'after the branch');

  await selectCard(taskCards(page).nth(1));
  await submitIntent(page, '[E2E:no-file] 第四轮：细化');
  // Attention folds may be closed here: folded turns give room back, never onto a card that stays.
  await noOverlap(page, 'with attention folds');
  await settledTurns(page, 4, taskCards(page));
  await noOverlap(page, 'after turn 4, folds opened');

  // A card added without a position takes the first clear spot instead of landing on row 0.
  await uploadThroughBrowser(page, 'site.png', 'image/png', scenarioPng('reference'));
  await noOverlap(page, 'after an upload without a position');

  await page.reload();
  await expect(taskCards(page).first()).toBeVisible();
  await noOverlap(page, 'after reload');
  await openAttentionFolds(page);
  await noOverlap(page, 'after reload, folds opened');
});
