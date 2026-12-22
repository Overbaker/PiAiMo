// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Real pointer movement captured for the replay cursor layer.
export async function click(page,locator) {
  await locator.waitFor({state:'visible'});const box=await locator.boundingBox();
  await page.mouse.move(box.x+box.width/2,box.y+box.height/2,{steps:24});
  await page.waitForTimeout(350);await locator.click();await page.waitForTimeout(500);
}
