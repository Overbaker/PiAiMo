// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { Locale } from '../../i18n.js';
import type { TutorialCue, TutorialStep, TutorialTarget } from './tutorial-steps.js';

export interface TutorialNarration {
  id: string; start: number; end: number; durationMs: number; text: string;
  focus: TutorialTarget[];
}

/** Reading time is planned per concept, not per mouse click. Source events remain continuous. */
export function tutorialNarration(step: TutorialStep, cues: TutorialCue[], language: Locale): TutorialNarration[] {
  const at = (id: string, offset = 0) => {
    const cue = cues.find(item => item.id === id);
    if (!cue) throw Error(`Missing narration cue: ${id}`);
    return cue.at + offset;
  };
  const target = (id: string) => step.tips.find(item => item.id === id)!.target;
  const capture = { selector: '.design-resource-card', text: 'capture.png' };
  const dialog = { selector: '[role="dialog"]' };
  type Beat = [string, number, number, string, string, TutorialTarget[]];
  const plans: Record<string, () => Beat[]> = {
    workspace: () => [
      ['workspace', step.clip!.start, 4000, '从右键菜单创建工作区。', 'Create a workspace from the context menu.', [dialog, { selector: '[role="menu"]' }, target('workspace-right-click')]],
      ['machine', at('connect', 100), 4000, '连接运行 Rhino 的机器。', 'Connect the machine running Rhino.', [dialog, target('connect-machine')]],
      ['document', at('document', 100), 4000, '指定本次设计使用的 Rhino 文档。', 'Choose the Rhino document for this design.', [{ selector: '.design-task-scope' }, target('choose-document')]],
    ],
    initial: () => [
      ['brief', step.clip!.start, 5000, '描述体量需求，生成围合庭院的初稿。', 'Describe the massing to generate a courtyard design.', [target('describe')]],
      ['result', at('generate', 4700), 3000, '初稿留在画布，作为后续修改的起点。', 'The initial result stays on the canvas for revision.', [target('initial-result')]],
    ],
    capture: () => [
      ['capture-entry', step.clip!.start, 4000, '这里可以直接截取 Rhino 当前视图。', 'Capture the current Rhino view here.', [target('capture-button')]],
      ['paste', at('paste', 500), 4000, '这次用 Ctrl+V，把剪贴板中的截图放入画布。', 'Here, Ctrl+V pastes the capture from the clipboard.', [capture, target('paste-capture')]],
      ['objects', at('objects'), 5000, '截图保留选中物体，可显示轮廓或回到 Rhino 选中。', 'Captured objects retain outlines and can be selected in Rhino.', [capture]],
      ['view', at('view'), 5000, '视角也随截图保存，可以在 Rhino 中恢复。', 'The saved viewpoint can also be restored in Rhino.', [{ selector: '[role="region"][aria-label="视图信息"]' }, { selector: '.capture-info-actions' }, capture]],
      ['annotate', at('mark', 200), 8000, '右键进入标注，圈出需要降低两层的区域。', 'Annotate from the context menu: mark the area to lower by two floors.', [{ ...capture, within: 'img' }, capture]],
    ],
    anchors: () => [
      ['constraint', step.clip!.start, 6000, '将初稿设为持久约束：后续保留庭院布局。', 'Keep the courtyard layout as a persistent constraint.', [{ selector: '.constraint-form' }, target('make-constraint')]],
      ['anchor', at('anchor', 500), 6000, '锚点绑定目标与要求；“未验证”表示尚未核对。', 'An anchor binds a target and requirement; Unverified means unchecked.', [target('anchor-meaning'), target('open-anchor')]],
      ['reference', at('reference'), 6000, '新参考也设为约束；保存要求不会触发生成。', 'Constrain the new reference too. Saving does not generate a design.', [{ selector: '.constraint-form' }, { selector: '.design-resource-card', text: '立面参考', within: 'img' }, target('new-reference')]],
    ],
    revision: () => [
      ['revise', step.clip!.start, 5000, '结合新要求、截图标注和约束，发起下一轮修改。', 'Revise using the new brief, annotations and constraints.', [target('describe-revision')]],
      ['compare', at('compare', 700), 3000, '得到第二轮结果，完成一次设计迭代。', 'The second result completes one design iteration.', [target('compare-rounds')]],
    ],
  };
  const plan = plans[step.id]?.();
  if (!plan || !step.clip) throw Error(`Missing narration plan: ${step.id}`);
  return plan.map(([id, start, durationMs, zh, en, focus], index) => ({
    id, start, end: plan[index + 1]?.[1] ?? step.clip!.end, durationMs,
    text: language === 'zh' ? zh : en, focus,
  }));
}

export function narrationAt(beats: TutorialNarration[], time: number): TutorialNarration | undefined {
  return beats.find(beat => time >= beat.start && time < beat.end) ?? (time >= (beats.at(-1)?.end ?? Infinity) ? beats.at(-1) : beats[0]);
}
