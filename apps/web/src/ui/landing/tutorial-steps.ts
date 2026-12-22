// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { Locale } from '../../i18n.js';

export interface TutorialBox { x: number; y: number; width: number; height: number }
export interface TutorialCue { id: string; at: number; box: TutorialBox | null }
export interface TutorialTarget { selector?: string; text?: string; within?: string; point?: TutorialBox; extendBottom?: number }
export type TutorialAction = 'click' | 'context' | 'double' | 'input' | 'keys' | 'look';
export interface TutorialTip {
  id: string; label: string; text: string; at: number; target: TutorialTarget; demoContext?: TutorialTarget; action: TutorialAction; keys: string[];
  clip: { start: number; end: number };
}
export interface TutorialStep { id: string; title: string; shortTitle: string; defaultTip: number; description?: string; clip?: { start: number; end: number }; tips: TutorialTip[] }
export const TUTORIAL_CLIP_SPEED = 1;
export const TUTORIAL_MAX_CLIP_MS = 4000;
type Words = [string, string];

/** Every major step starts at its first operation, before its click or input. */
export function tutorialSteps(recording: { duration: number; cues?: TutorialCue[] }, language: Locale): TutorialStep[] {
  const word = (values: Words) => values[language === 'zh' ? 0 : 1];
  const cue = (id: string) => { const value = recording.cues?.find(item => item.id === id); if (!value || !Number.isFinite(value.at)) throw Error(`Missing tutorial cue: ${id}`); return value; };
  const at = (id: string, offset: number) => Math.max(0, Math.min(recording.duration - 1, cue(id).at + offset));
  const operation = (id: string, label: Words, text: Words, action: TutorialAction, snapshot: [string, number], target: TutorialTarget, clip: [string, number, string, number], keys: string[] = []): TutorialTip => {
    const start = at(clip[0], clip[1]), end = Math.min(at(clip[2], clip[3]), start + TUTORIAL_MAX_CLIP_MS * TUTORIAL_CLIP_SPEED);
    if (end <= start) throw Error(`Invalid tutorial clip: ${id}`);
    const demoContext: TutorialTarget | undefined = id === 'mark-image' ? { selector: '.design-resource-card', text: 'capture.png', within: 'img' }
      : id === 'open-capture' ? { selector: '.design-resource-card', text: 'capture.png' }
      : id === 'choose-document' ? { selector: '.design-task-scope' }
      : id === 'connect-machine' ? { selector: '[role="dialog"]' }
      : id === 'make-constraint' ? { selector: '.constraint-form' }
      : id === 'persistent' ? { selector: '.constraint-scope' }
      : id === 'save-constraint' ? { selector: 'article[aria-label="保留庭院布局"]' } : undefined;
    return { id, label: word(label), text: word(text), action, at: at(...snapshot), target, demoContext, keys, clip: { start, end } };
  };
  const blank = cue('workspace').box!;
  const point = { x: blank.x + blank.width / 2 - 40, y: blank.y + blank.height / 2 - 32, width: 80, height: 64 };
  const initial = { selector: '.design-resource-card:not(.kind-task)', text: '初步结果', within: 'header' };
  const capture = { selector: '.design-resource-card', text: 'capture.png', within: 'header' };
  const steps: TutorialStep[] = [
    { id: 'workspace', title: word(['进入工作区，连接 Rhino', 'Enter a workspace and connect Rhino']), shortTitle: word(['工作区', 'Workspace']), defaultTip: 0, tips: [
      operation('workspace-right-click', ['在空白处右键', 'Right-click the empty canvas'], ['在高亮的空白处右键，打开画布菜单。', 'Right-click the highlighted empty area to open the canvas menu.'], 'context', ['workspace', 350], { point }, ['workspace', 1200, 'workspace', 2400], [language === 'zh' ? '右键' : 'Right-click']),
      operation('workspace-menu', ['点击“新建任务区…”', 'Click New task area'], ['点击这一项，为工作区命名并确认。', 'Choose this item, name the workspace, and confirm.'], 'click', ['workspace', 1800], { selector: '[role="menuitem"]', text: '新建任务区' }, ['workspace', 2300, 'workspace', 5300]),
      operation('connect-machine', ['点击“无设备”', 'Click No device'], ['从设备菜单连接机器；新设备先完成配对。', 'Connect a machine from this menu; pair a new machine first.'], 'click', ['connect', 100], { selector: 'button[aria-label="设备：无，配对设备"]' }, ['connect', 500, 'connect', 4000]),
      operation('choose-document', ['点击“文件”打开文件面板', 'Click Files'], ['“文件”按钮会打开“任务与文件”；在里面添加 Rhino 文档并允许修改。', 'The Files button opens Tasks and files. Add the Rhino document there and allow editing.'], 'click', ['document', 100], { selector: '.design-status-bar .status-run' }, ['document', 100, 'document', 3900]),
    ] },
    { id: 'initial', title: word(['输入需求，生成初稿', 'Describe the design and generate it']), shortTitle: word(['初稿', 'First result']), defaultTip: 0, tips: [
      operation('describe', ['点击输入框', 'Click the input box'], ['输入：“生成一栋围合庭院的四层建筑”。', 'Enter: “Generate a four-storey building around a courtyard.”'], 'input', ['input', 100], { selector: '.aimo-dock-textarea' }, ['input', 1800, 'input', 4500]),
      operation('send-initial', ['点击发送箭头', 'Click Send'], ['需求写好后，点击这个箭头一次。', 'When the request is ready, click this arrow once.'], 'click', ['generate', 800], { selector: '.aimo-dock-submit-btn' }, ['generate', 1100, 'generate', 4800]),
      operation('initial-result', ['查看第一轮结果', 'Review round 1'], ['初稿留在画布上，后面会用它继续修改。', 'The initial result stays on the canvas for the next iteration.'], 'look', ['generate', 4700], { ...initial, within: 'img' }, ['generate', 1100, 'generate', 4800]),
    ] },
    { id: 'capture', title: word(['截图、粘贴，再标注', 'Capture, paste, then annotate']), shortTitle: word(['截图标注', 'Capture']), defaultTip: 0, tips: [
      operation('capture-button', ['找到默认截图按钮', 'Locate the capture button'], ['此按钮可直接截取 Rhino 视图。下面演示另一条路径：Ctrl+V 粘贴。', 'This button captures Rhino directly. Next we show the clipboard path: Ctrl+V.'], 'look', ['captureButton', 400], { selector: 'button[aria-label="截取 Rhino 视图"]' }, ['captureButton', 700, 'captureButton', 2900]),
      operation('paste-capture', ['点击空白处，按 Ctrl+V', 'Click empty space, then Ctrl+V'], ['Rhino 截图已在剪贴板中；在这里粘贴一次。', 'The Rhino capture is on the clipboard. Paste it here once.'], 'keys', ['paste', 500], { point }, ['paste', 1200, 'objects', 400], ['Ctrl', 'V']),
      operation('open-capture', ['点击截图标题', 'Click the capture title'], ['选中截图，打开物体和视角信息。', 'Select the capture to reveal its object and view controls.'], 'click', ['objects', -100], capture, ['objects', 0, 'objects', 2500]),
      operation('capture-context', ['看物体与视角入口', 'Find the object and view controls'], ['“恢复视角”回到截图角度；“在宿主里选中”对应原物体。', 'Restore view returns to the captured viewpoint; Select in host locates the original objects.'], 'look', ['objects', 500], { selector: '.capture-info-actions' }, ['objects', 1700, 'objects', 3800]),
      operation('mark-image', ['在截图标题上右键', 'Right-click the capture title'], ['选择“标注修改位置”，圈出要降低的部分并写下要求。', 'Choose Mark changes, circle the part to lower, and enter the requirement.'], 'context', ['mark', 200], capture, ['mark', 1300, 'mark', 3800], [language === 'zh' ? '右键' : 'Right-click']),
    ] },
    { id: 'anchors', title: word(['把结果和参考设为约束', 'Constrain the result and reference']), shortTitle: word(['锚点', 'Anchors']), defaultTip: 0, tips: [
      operation('make-constraint', ['在初稿标题上右键', 'Right-click the initial result'], ['选择“设为约束”，为这张结果添加要求。', 'Choose Set as constraint to attach a requirement to this result.'], 'context', ['constraint', 200], initial, ['constraint', 1300, 'constraint', 1550], [language === 'zh' ? '右键' : 'Right-click']),
      operation('persistent', ['选择“持久”', 'Choose Persistent'], ['要求填“保留庭院布局”；选择“持久”，让后续迭代继续使用。', 'Require the courtyard layout to remain; choose Persistent to carry it into later iterations.'], 'click', ['constraint', 1570], { selector: '.constraint-scope label', text: '持久' }, ['constraint', 1570, 'constraint', 2200]),
      operation('save-constraint', ['点击“设为约束”', 'Save the constraint'], ['点击保存。这一步只记录要求，不会生成模型。', 'Save the requirement. This does not start a generation.'], 'click', ['constraint', 3200], { selector: '.constraint-form button[type="submit"]' }, ['constraint', 3500, 'constraint', 5800]),
      operation('open-anchor', ['双击锚点卡标题', 'Double-click the anchor title'], ['保存后会出现这张锚点卡；双击标题，展开要求与状态。', 'The saved anchor appears here. Double-click its title to reveal its requirement and state.'], 'double', ['anchor', 500], { selector: 'article[aria-label="保留庭院布局"]', within: 'header' }, ['anchor', 1000, 'anchor', 2700], [language === 'zh' ? '双击' : 'Double-click']),
      operation('anchor-meaning', ['看锚点绑定的要求', 'Read the anchor requirement'], ['锚点＝目标＋要求。“未验证”表示还没核对，保存要求不会生成模型。', 'An anchor binds a target and requirement. Unverified means unchecked; saving it does not generate a model.'], 'look', ['anchorState', 500], { selector: '.design-anchor-card-strips dd', text: '保留', extendBottom: 20 }, ['anchor', 1000, 'anchor', 2900]),
      operation('new-reference', ['确认已有两条约束', 'Check the two constraints'], ['新参考也设为持久约束：“采用竖向遮阳”。现在仍只有初稿这一轮。', 'Constrain the new reference to use vertical fins too. Only the initial round exists so far.'], 'look', ['saved', 400], { selector: '.aimo-dock-constraint-count' }, ['reference', 1700, 'reference', 4500]),
    ] },
    { id: 'revision', title: word(['带着约束继续改稿', 'Revise with constraints']), shortTitle: word(['改稿', 'Revision']), defaultTip: 0, tips: [
      operation('describe-revision', ['点击输入框写改稿要求', 'Enter the revision request'], ['写明：降低临街侧两层，保留庭院，并加入竖向遮阳。', 'Ask to lower the street-facing wing by two storeys, retain the courtyard, and add vertical fins.'], 'input', ['next', 200], { selector: '.aimo-dock-textarea' }, ['next', 1800, 'next', 3600]),
      operation('submit-revision', ['点击发送一次', 'Click Send once'], ['截图标记和两条约束一起用于这次改稿。', 'The annotated capture and both constraints guide this revision.'], 'click', ['next', 2800], { selector: '.aimo-dock-submit-btn' }, ['next', 3400, 'compare', 500]),
      operation('compare-rounds', ['查看第二轮结果', 'Review round 2'], ['初稿是第 1 轮，改稿是第 2 轮。保存约束没有额外运行。', 'The initial design is round 1 and the revision is round 2. Saving constraints added no run.'], 'look', ['compare', 700], { selector: '.design-resource-card:not(.kind-task)', text: '优化结果', within: 'img' }, ['next', 3400, 'compare', 500]),
    ] },
  ];
  const descriptions: Words[] = [
    ['右键创建工作区，绑定机器与 Rhino 文档。', 'Create a workspace from the context menu, then connect a machine and Rhino document.'],
    ['用一句需求生成初稿，结果保留在画布上。', 'Generate an initial design from a brief; the result stays on the canvas.'],
    ['Rhino 截图可用 Ctrl+V 粘贴；右键标注修改位置。截图同时保留物体与视角。', 'Paste a Rhino capture with Ctrl+V and annotate it from the context menu. Captures retain objects and viewpoints.'],
    ['把结果和新参考设为持久 constraint。锚点绑定目标与要求；“未验证”表示尚未核对，保存不会触发生成。', 'Make the result and new reference persistent constraints. Anchors bind targets to requirements; Unverified means unchecked. Saving does not generate a design.'],
    ['新要求、截图标注和已有约束一起用于下一轮，形成最小迭代。', 'The new brief, annotations and constraints guide the next round, completing the loop.'],
  ];
  return steps.map((step, index) => ({ ...step, description: word(descriptions[index]!), clip: {
    start: step.tips[0]!.at,
    end: index + 1 < steps.length ? steps[index + 1]!.tips[0]!.at - 100 : recording.duration - 100,
  } }));
}
