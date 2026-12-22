// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';
const zh = {
  sent: '已发送到 AiMo', queuedOffline: '已离线排队，连接恢复后送达', connectorNotRunning: '已暂存，请打开 Launcher 后送达',
  spoolFull: '暂存已满，请打开 Launcher 发送后重试', unpaired: '请在 Launcher 中登录并配对设备',
  noDestination: '已排队，打开 AiMo 工作台后送达', pageViewport: '不支持布局视口，请切到模型视口后重试',
  imageTooLarge: '图像过大，请缩小视口后重试', deviceUnauthorized: '请在项目中授权此设备后重试',
  received: '已收到宿主捕捉', undoReference: '撤销引用', destinationHere: '截图送到这里', retry: '重试',
  destinationFailed: '截图目的地登记失败，请重试',
  pasted: (host: string, count: number) => `已粘贴 ${host} 视图 · ${count} 个对象`,
  pasteAreaUnavailable: '任务区已关闭，请打开任务区后重新粘贴',
  pasteSaveFailed: '任务区的更改尚未保存，请保存后重试',
  pasteFailed: '粘贴未完成，请重试',
  captureFilename: (host: string) => `${host} 视图.png`,
  restoreUnavailable: '未找到此捕捉的本人设备，无法在宿主里选中或恢复视角',
};
const en: typeof zh = {
  sent: 'Sent to AiMo', queuedOffline: 'Queued offline; delivery resumes on reconnect', connectorNotRunning: 'Saved locally; open Launcher to deliver',
  spoolFull: 'Local queue is full; open Launcher to send, then retry', unpaired: 'Sign in and pair this device in Launcher',
  noDestination: 'Queued; open the AiMo workbench to receive it', pageViewport: 'Switch from the page viewport to a model viewport and retry',
  imageTooLarge: 'Image is too large; reduce the viewport size and retry', deviceUnauthorized: 'Authorize this device in the project and retry',
  received: 'Host capture received', undoReference: 'Undo reference', destinationHere: 'Captures arrive here', retry: 'Retry',
  destinationFailed: 'Capture destination could not be registered. Retry',
  pasted: (host: string, count: number) => `Pasted ${host} view · ${count} objects`,
  pasteAreaUnavailable: 'This task area is closed. Open an area and paste again.',
  pasteSaveFailed: 'This area has unsaved changes. Save them, then retry.',
  pasteFailed: 'Paste did not complete. Retry.',
  captureFilename: (host: string) => `${host} view.png`,
  restoreUnavailable: 'The capture source could not be matched to your device. Host selection and view restore are unavailable.',
};
export const hostCaptureText = pick<typeof zh>({ zh, en });
export const hostCaptureTextByLocale = { zh, en };
