// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';
const operationLabels: Record<'zh' | 'en', Record<string, string>> = {
  zh: { read: '读取', write: '写入', edit: '编辑', powershell: 'PowerShell', bash: 'bash', mcp_list: '列出 MCP 工具', mcp_call: '调用 MCP 工具' },
  en: { read: 'Read', write: 'Write', edit: 'Edit', powershell: 'PowerShell', bash: 'bash', mcp_list: 'List MCP tools', mcp_call: 'Call MCP tools' },
};
const sandboxReasons: Record<'zh' | 'en', Record<string, string>> = {
  zh: {
    sandbox_not_installed: 'Windows 沙箱未安装；请在管理员批准后重新安装 AiMoOutput。',
    sandbox_profile_grant_present: 'Windows 沙箱被授予了读取用户目录的权限（可能由其他程序配置）；为保护个人文件，本地工具已停用。请联系管理员撤销该授权。',
    sandbox_identity_mismatch: 'Windows 沙箱组件校验不一致；请在管理员批准后重新安装 AiMoOutput。',
    sandbox_selftest_failed: 'Windows 沙箱自检失败；请在管理员批准后重新安装 AiMoOutput，然后重试。',
    sandbox_platform_unsupported: '此电脑不支持 Windows 沙箱；请改用受支持的 Windows 电脑。',
  },
  en: {
    sandbox_not_installed: 'Windows sandbox is not installed. Reinstall AiMoOutput with administrator approval.',
    sandbox_profile_grant_present: 'The Windows sandbox was granted read access to your user profile (possibly by another program), so local tools are disabled to protect personal files. Ask an administrator to remove that grant.',
    sandbox_identity_mismatch: 'Windows sandbox components failed verification. Reinstall AiMoOutput with administrator approval.',
    sandbox_selftest_failed: 'Windows sandbox self-test failed. Reinstall AiMoOutput with administrator approval, then retry.',
    sandbox_platform_unsupported: 'This computer does not support Windows sandbox. Choose a supported Windows computer.',
  },
};
const sandboxReasonKey = (reason?: string): string => reason?.startsWith('sandbox_selftest_failed:') ? 'sandbox_selftest_failed' : reason ?? '';
const zh = {
  deviceOffline: '设备离线；云端对话与已保存范围保留，本地工具等待重连。',
  runtimeUnconfirmed: '本地运行能力尚未确认。',
  runtimeUnavailable: (reason?: string, sandbox?: string) => (sandbox === 'srt-windows' ? sandboxReasons.zh[sandboxReasonKey(reason)] : undefined) ?? `本地工具执行器不可用：${reason ?? '沙箱后端未就绪'}。`,
  runtimeAvailable: (sandbox: string, operations: readonly string[] = []) => {
    const labels = Object.entries(operationLabels.zh).filter(([kind]) => operations.includes(kind)).map(([, label]) => label);
    return `本地工具：${sandbox === 'srt-windows' ? 'Windows 沙箱' : 'Docker'} · ${labels.length ? '可用 ' + labels.join(' / ') : '当前授权无可用操作'}`;
  },
  runtimeIncompatible: '本地工具协议不兼容，请更新 Connector。',
  workspaceDriveNotAllowed: '该文件夹不在允许本地工具使用的磁盘上（默认 C、D 盘）；请选择这些盘上的文件夹，或请管理员调整。',
  workspaceUnauthorized: '目录未授权或已撤销；请在项目文件面板重新授权。',
  grantChanged: '目录授权已变化，请重新选择并保存。',
  summary: '文件夹授权与 MCP', folder: '当前任务文件夹', none: '不使用文件夹', empty: '尚未授权文件夹',
  add: '添加文件夹', replace: '更换文件夹', computer: '选择电脑', readOnly: '只读', writable: '可修改', permission: '文件夹权限',
  pathLocked: '请先完成或取消当前请求，再添加文件夹。', pathInvalid: '请核对文件夹路径，长度不能超过 4096 个字符。', pathUnavailable: '此路径不可用或不允许授权，请重新添加并选择其他文件夹。',
  cancel: '取消请求', retry: '重试', loading: '正在读取文件夹…',
  noComputer: '请先连接一台电脑，再添加文件夹。', upgrade: '更新 Connector 后可添加文件夹。',
  native: (name: string) => `已在「${name}」上打开授权窗口：在地址栏输入路径或直接浏览到文件夹，然后点「授权此文件夹」。`,
  binding: '本机已确认，正在保存到项目…', authorized: '文件夹已授权到本项目。',
  cancelled: '已取消文件夹选择。', expired: '请求已过期，请重新添加文件夹。', rejected: '未授予文件夹权限，可以重新选择。',
  unavailable: '无法打开文件夹选择窗口，请检查电脑连接后重试。',
  noSession: '所选电脑没有当前账号的交互桌面，请登录该电脑后重试。', busy: '该电脑正在确认另一个请求，请完成或取消后重试。',
  uncertain: '请求结果尚未确认；请刷新或重试同一请求。',
  default: '设为项目默认', defaultSet: '已设为项目默认；已有任务的选择保持不变。',
  revoke: '撤销授权', revokeWarning: '撤销后，使用此文件夹的运行中任务将停止。电脑离线时需等待它重新连接确认。',
  confirmRevoke: '确认撤销', keep: '保留授权', revoking: '等待电脑确认撤销', revoked: '权限已撤销',
  conflict: '项目文件夹已在其他页面更新。已刷新列表，请核对后重试；当前选择保留。',
  failed: '操作未完成，请检查连接后重试。', unavailableFolder: '所选文件夹当前不可用；请连接电脑或重新授权。',
  save: '保存授权', saving: '正在保存…', saved: '已保存授权；下次提交时生效。',
  filesHelp: '单个文件可在下方添加并授权。', noMcp: '暂无可用的 MCP 服务。',
  mcpUnavailable: '已选 MCP 不再可用；请取消勾选，或恢复服务后保存。', unavailableLabel: '当前不可用', removeMcp: '取消勾选可移除',
};
const en: typeof zh = {
  deviceOffline: 'The computer is offline. The cloud conversation and saved scope are kept while local tools wait to reconnect.',
  runtimeUnconfirmed: 'Local tool availability has not been confirmed.',
  runtimeUnavailable: (reason?: string, sandbox?: string) => (sandbox === 'srt-windows' ? sandboxReasons.en[sandboxReasonKey(reason)] : undefined) ?? `Local tools are unavailable: ${reason ?? 'the sandbox is not ready'}.`,
  runtimeAvailable: (sandbox: string, operations: readonly string[] = []) => {
    const labels = Object.entries(operationLabels.en).filter(([kind]) => operations.includes(kind)).map(([, label]) => label);
    return `Local tools: ${sandbox === 'srt-windows' ? 'Windows sandbox' : 'Docker'} · ${labels.length ? 'Available ' + labels.join(' / ') : 'No operations available for this grant'}`;
  },
  runtimeIncompatible: 'The local tool protocol is incompatible. Update Connector.',
  workspaceDriveNotAllowed: 'This folder is not on a drive allowed for local tools (C and D by default). Choose a folder on an allowed drive, or ask an administrator to adjust the setting.',
  workspaceUnauthorized: 'Folder access is missing or revoked. Authorize it again in this project’s Files panel.',
  grantChanged: 'Folder access has changed. Select it again and save.',
  summary: 'Folder access & MCP', folder: 'Folder for this task', none: 'No folder', empty: 'No folder authorized yet',
  add: 'Add folder', replace: 'Change folder', computer: 'Choose computer', readOnly: 'Read-only', writable: 'Can modify', permission: 'Folder permission',
  pathLocked: 'Complete or cancel the current request before adding another folder.', pathInvalid: 'Check the folder path. It must be at most 4096 characters.', pathUnavailable: 'This path is unavailable or cannot be authorized. Add the folder again and choose another one.',
  cancel: 'Cancel request', retry: 'Retry', loading: 'Loading folders…',
  noComputer: 'Connect a computer to add a folder.', upgrade: 'Update Connector to add folders.',
  native: (name: string) => `A window is open on “${name}”: type a path in the address bar or browse to the folder, then click Allow.`,
  binding: 'Confirmed locally. Saving to this project…', authorized: 'Folder access saved for this project.',
  cancelled: 'Folder selection cancelled.', expired: 'The request expired. Add the folder again.', rejected: 'Folder access was not granted. You can choose again.',
  unavailable: 'Could not open the folder picker. Check the computer connection and retry.',
  noSession: 'Your account has no interactive desktop on that computer. Sign in there and retry.', busy: 'That computer is confirming another request. Complete or cancel it, then retry.',
  uncertain: 'The request result is not confirmed. Refresh or retry the same request.',
  default: 'Set as project default', defaultSet: 'Project default saved. Existing task selections are unchanged.',
  revoke: 'Revoke access', revokeWarning: 'Revoking access stops running tasks using this folder. An offline computer must reconnect to confirm.',
  confirmRevoke: 'Confirm revocation', keep: 'Keep access', revoking: 'Waiting for the computer to confirm revocation', revoked: 'Access revoked',
  conflict: 'Project folders changed in another page. The list has refreshed; review and retry. Your selection is kept.',
  failed: 'The action could not finish. Check the connection and retry.', unavailableFolder: 'The selected folder is unavailable. Connect the computer or authorize it again.',
  save: 'Save access', saving: 'Saving…', saved: 'Access saved. It applies to the next submission.',
  filesHelp: 'Add and authorize individual files below.', noMcp: 'No MCP services are available.',
  mcpUnavailable: 'A selected MCP service is unavailable. Uncheck it or restore the service before saving.', unavailableLabel: 'Unavailable', removeMcp: 'Uncheck to remove',
};
export const projectFolderAccessMessages = { zh, en };
export const folderText = pick(projectFolderAccessMessages);
