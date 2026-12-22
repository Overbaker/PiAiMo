// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Only this exact server-owned delivery-policy preamble may precede a scenario marker.
// Two newlines are the string form; three are the text-block join form.
const timestamp = String.raw`\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z`;
const deliveryPreamble = new RegExp(String.raw`^Task delivery objective: (?:short|long); original admission (${timestamp}); deadline (${timestamp})\. Publish verified partial artifacts with aimo_checkpoint within 120 seconds and at intervals no longer than 300 seconds\. Do not lower acceptance criteria or claim success because time expired\.\n{2,3}`);
export function scenarioInputText(text) {
  const match = deliveryPreamble.exec(text);
  if (!match || !Number.isFinite(Date.parse(match[1])) || !Number.isFinite(Date.parse(match[2]))) return text;
  return text.slice(match[0].length);
}
export function startsScenario(text) {
  return /^(?:\[E2E:|运行参数程序：\[E2E:program\])/.test(scenarioInputText(text));
}
