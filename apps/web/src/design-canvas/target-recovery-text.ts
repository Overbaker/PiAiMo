// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { TargetAddress, TargetCandidate } from '@aimo/contracts/web';
import { pick } from '../i18n.js';
import { targetMetadata } from '../target-presentation.js';

/** Interface text for target recovery; the service message is only a fallback for unknown codes. */
export const recoveryText = {
  dockMessage: () => pick({ zh: '所选文档当前不可用。请在 Rhino 中打开原文件后点「刷新并重试」，或改选下面的文档。', en: 'The selected document is unavailable. Open the original file in Rhino and choose "Refresh and retry", or pick a document below.' }),
  refreshAndRetry: () => pick({ zh: '刷新并重试', en: 'Refresh and retry' }),
  chooseCurrent: () => pick({ zh: '选择当前文档', en: 'Choose a current document' }),
  sendWithoutTarget: () => pick({ zh: '不指定目标发送', en: 'Send without a target' }),
  close: () => pick({ zh: '关闭提示', en: 'Dismiss' }),
  send: () => pick({ zh: '发送', en: 'Send' }),
  choosePlaceholder: () => pick({ zh: '选择要改用的文档…', en: 'Choose a document…' }),
  dockWaiting: () => pick({ zh: '等待你在任务卡上选择要继续的文档', en: 'Waiting for you to choose a document on the task card' }),
  refresh: () => pick({ zh: '刷新', en: 'Refresh' }),
  showAll: (count: number) => pick({ zh: `显示全部（${count}）`, en: `Show all (${count})` }),
  truncated: () => pick({ zh: '还有更多文档未列出，请在 Rhino 中关闭无关文档后点「刷新」。', en: 'More documents are not listed. Close unrelated documents in Rhino, then choose "Refresh".' }),
  incomplete: () => pick({ zh: '部分设备的文档列表未完整读取。', en: 'Some devices did not report a complete document list.' }),
  rebound: (label: string) => pick({ zh: `已改用「${label}」继续。`, en: `Continuing with "${label}".` }),
  historyDone: () => pick({ zh: '本任务仅查看历史，未写入任何文档。', en: 'This task only reviewed history; no document was changed.' }),
  failed: () => pick({ zh: '操作未完成，请重试。', en: 'The action did not complete. Try again.' }),
  // aimo-document-lineage D9: short verbs; the reason sits on the status line above them.
  samePathReopened: () => pick({ zh: '原路径的文件已重新打开', en: 'The original file has been reopened' }),
  closedOpenAndRefresh: () => pick({ zh: '原文档已关闭，在 Rhino 打开后点刷新', en: 'The original document is closed; open it in Rhino, then refresh' }),
  closedChooseOther: () => pick({ zh: '原文档已关闭，可换一份文档继续', en: 'The original document is closed; you can continue with another one' }),
  rhinoOutputUnavailable: () => pick({ zh: 'Grasshopper 关联的 Rhino 输出文档不可用，打开后点刷新', en: 'The Rhino output of this Grasshopper definition is unavailable; open it, then refresh' }),
  offline: () => pick({ zh: '设备离线，连接后继续', en: 'The device is offline; continue once it reconnects' }),
  fileFacts: (current: string | undefined, recorded: string | undefined, source: string | undefined) => pick({
    zh: [current && `文件修改于 ${current}`, recorded && `上次记录 ${recorded}${source ? `（${source}）` : ''}`].filter(Boolean).join(' · '),
    en: [current && `File modified ${current}`, recorded && `last recorded ${recorded}${source ? ` (${source})` : ''}`].filter(Boolean).join(' · ') }),
  unsavedLost: () => pick({ zh: '上次有未保存的修改，可能未写入文件', en: 'There were unsaved changes last time; they may not be in the file' }),
  source: (source: 'aimo' | 'manual' | 'external') => pick({ aimo: { zh: 'AiMo', en: 'AiMo' }, manual: { zh: '手动保存', en: 'saved manually' }, external: { zh: '关闭期间变化', en: 'changed while closed' } }[source]),
  continue: () => pick({ zh: '继续', en: 'Continue' }),
  changeDocument: () => pick({ zh: '换文档', en: 'Other document' }),
  viewRecordOnly: () => pick({ zh: '只看记录', en: 'Records only' }),
  useThis: () => pick({ zh: '用这个', en: 'Use this' }),
  samePath: () => pick({ zh: '原路径', en: 'Original path' }),
  otherDocument: () => pick({ zh: '其他', en: 'Other' }),
  more: () => pick({ zh: '更多操作', en: 'More actions' }),
};

/** Name, then file name, then kind and short id; never empty or "undefined". */
export function documentLabel(value: { hostKind?: string; documentName?: string; filePath?: string; target?: TargetAddress }): string {
  const name = value.documentName?.trim();
  if (name) return name;
  const file = value.filePath?.split(/[\\/]/).filter(Boolean).pop()?.trim();
  if (file) return file;
  const meta = value.target ? targetMetadata(value.target) : null;
  const kind = value.hostKind ?? meta?.targetKind ?? 'Rhino';
  const id = meta && 'documentId' in meta && meta.documentId ? ' ' + meta.documentId.slice(0, 8) : '';
  return pick({ zh: `${kind} 文档${id}`, en: `${kind} document${id}` });
}

export const candidateLabel = (candidate: TargetCandidate): string => documentLabel(candidate);
