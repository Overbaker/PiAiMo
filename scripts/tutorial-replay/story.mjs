// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Guidance follows visible product actions; it never adds product controls to the replay.
export const story = {
  workspace: ['先右键打开设计工作区入口', '在空白画布右键 → 新建任务区，为这次设计建一个独立工作区。', 'Open the workspace menu', 'Right-click the empty canvas → New task area, then name this design workspace.'],
  connect: ['连接演示机器', '打开设备菜单，配对执行机器。机器和 Rhino 实例在此演示中使用示例数据。', 'Connect the demo machine', 'Open the device menu and pair the execution machine. This walkthrough uses a simulated machine and Rhino instance.'],
  document: ['选择这次设计使用的 Rhino 文档', '在“任务与文件”中添加 Rhino 文档，并明确选择“允许修改”。', 'Select the Rhino document', 'In Tasks and files, add the Rhino document and explicitly allow editing.'],
  input: ['输入第一轮需求', '生成一栋围合庭院的四层建筑。先描述目标，再发送。', 'Describe the first version', 'Ask for a four-storey building surrounding a courtyard, then send the request.'],
  generate: ['第 1 轮：生成初稿', '这里只发送一次。生成完成后，初稿留在画布上。', 'Round 1: generate the initial design', 'Send once. The initial result stays on the canvas when generation finishes.'],
  captureButton: ['默认截图按钮在这里', '左侧“截取 Rhino 视图”按钮可直接放图。本例接着演示 Rhino 截图后的 Ctrl+V 粘贴。', 'Locate the default capture button', 'The left Capture Rhino view button places a capture directly. Next, this example uses Ctrl+V after a Rhino capture.'],
  paste: ['回到画布，按 Ctrl + V', 'Rhino 截图已进入剪贴板；点击空白画布，再按 Ctrl+V 粘贴一次。', 'Return to the canvas and press Ctrl+V', 'The simulated Rhino capture is on the clipboard. Click the empty canvas and paste once.'],
  objects: ['截图也带着选中的物体', '截图前在 Rhino 选中的物体会带入截图；对象轮廓与“在宿主里选中”可对应回模型。', 'The capture includes selected objects', 'Objects selected in Rhino travel with the capture. Their outlines and Select in host relate the image back to the model.'],
  view: ['截图保留当时的视角', 'Perspective、相机位置和视图信息一起保留；“在 Rhino 中恢复视角”可回到这个观察角度。', 'The capture retains its view', 'Perspective, camera position and view information are retained. Restore view in Rhino returns to that viewpoint.'],
  mark: ['打开截图，标出修改位置', '先聚焦截图，再右键“标注修改位置”。圈出临街一侧：降低两层，庭院保持不变。', 'Open the capture and mark the change', 'Focus the capture, then right-click Mark changes. Mark the street-facing wing: lower it by two storeys and retain the courtyard.'],
  constraint: ['把初稿设为持久约束', '目标选这张初稿，要求填“保留围合庭院布局”，作用范围选“持久”。这里只保存要求。', 'Make the initial result a persistent constraint', 'Use the initial result as the target, require the courtyard layout to remain, and choose Persistent. This only saves a requirement.'],
  anchor: ['双击展开这张锚点卡', '锚点把“目标”（这张初稿）和“要求”（保留庭院布局）绑定；双击展开可看当前状态，后续迭代继续使用。', 'Double-click to expand the anchor', 'This anchor binds the initial result to the requirement to retain its courtyard. Expand it to see its state; it remains in later iterations.'],
  anchorState: ['确认要求，不等于已经满足', '“未验证”表示尚未核对结果；依据改变后会提示待复核。设为 constraint 本身不会运行模型。', 'A requirement is not proof of compliance', 'Unverified means the result has not been checked. Changed evidence may require review. Setting a constraint does not run the model.'],
  reference: ['把新参考也设为约束', '加入立面参考图，将“采用竖向遮阳”设为持久要求。两个锚点分别保留布局、约束立面。', 'Constrain the new reference too', 'Add the facade reference and persist the requirement to use vertical fins. The two anchors govern layout and facade.'],
  saved: ['约束已保存，还没有再次生成', '此时仍只有第 1 轮。两条 constraint 只是保存好了，接下来才发送改稿需求。', 'Constraints saved; no new generation yet', 'Only round 1 exists at this point. Both constraints are saved; the revision request comes next.'],
  next: ['第 2 轮：只发送一次改稿请求', '带上截图标记和两条约束，降低临街一侧两层，并加入竖向遮阳。', 'Round 2: send one revision request', 'Use the annotated capture and both constraints to lower the street-facing wing and add vertical fins.'],
  compare: ['初稿保留，改稿新增一版', '画布保留第 1 轮用于对照；第 2 轮只生成这一个改稿。保存约束没有额外触发运行。', 'Keep the initial design alongside one revision', 'Round 1 remains for comparison. Round 2 creates one revision; saving constraints did not trigger an extra run.'],
};
