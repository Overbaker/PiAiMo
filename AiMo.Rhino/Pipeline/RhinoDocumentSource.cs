// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using AiMo.Common.Targeting;
using Rhino;

namespace AiMo.Rhino.Pipeline
{
    /// <summary>
    /// <see cref="IRhinoDocumentSource"/> 真机适配器:按运行时会话身份(<see cref="RhinoDocumentIdentityMap"/>)
    /// 定位打开的 Rhino 文档。纯逻辑判定在 <see cref="RhinoDocumentResolver"/>,本类只提供「按 id 找打开文档」。
    /// 身份只存在于进程内存,**不写文档用户文本** —— 会话捕获不得弄脏用户文档(task 8.1g)。
    /// </summary>
    sealed class RhinoDocumentSource : IRhinoDocumentSource
    {
        // 身份必须进程内共享:本类在会话捕获处与执行处各自 new,每实例一份映射会让捕获到的 id 在执行侧查不到。
        static RhinoDocumentIdentityMap Identities => RhinoDocumentIdentityMap.Shared;

        public bool IsOpen(Guid documentId)
        {
            return Find(documentId) != null;
        }

        /// <summary>按会话身份查打开文档;未指定/未登记/已关闭一律返回 null(绝不改找别的文档)。</summary>
        public RhinoDoc Find(Guid documentId)
        {
            if (!Identities.TryGetRuntimeSerialNumber(documentId, out uint runtimeSerialNumber))
            {
                return null;
            }
            // fail-closed(task 8.1d):运行期序号在打开文档间本应唯一,但「返回第一个命中」等于让**枚举顺序**
            // 决定打在哪个文档上。真出现重复就说明前提被破坏了,此时宁可整条 run 失败,也不猜一个。
            RhinoDoc match = null;
            foreach (RhinoDoc doc in RhinoDoc.OpenDocuments())
            {
                if (doc.RuntimeSerialNumber == runtimeSerialNumber)
                {
                    if (match != null)
                    {
                        return null;
                    }
                    match = doc;
                }
            }
            return match;
        }

        /// <summary>
        /// 按磁盘路径找打开的文档 —— 块F resume 的重验证入口。**不读活动文档**:
        /// 路径是跨进程唯一稳定的文档身份;未保存的文档没有路径,因此根本不可 resume(明确失败,不猜)。
        /// 命中 >1 同样 fail-closed。
        /// </summary>
        public RhinoDoc FindByPath(string documentPath)
        {
            if (string.IsNullOrEmpty(documentPath))
            {
                return null;
            }
            RhinoDoc match = null;
            foreach (RhinoDoc doc in RhinoDoc.OpenDocuments())
            {
                if (string.Equals(doc.Path, documentPath, StringComparison.OrdinalIgnoreCase))
                {
                    if (match != null)
                    {
                        return null;
                    }
                    match = doc;
                }
            }
            return match;
        }

        /// <summary>
        /// 按显示名找打开的文档。**重名 fail-closed** —— 返回第一个命中等于让枚举顺序决定改哪份文档,
        /// 而两份同名文档正是用户最容易搞混、也最难事后察觉改错了的情形。
        /// </summary>
        public RhinoDoc FindByName(string documentName, out bool ambiguous)
        {
            ambiguous = false;
            if (string.IsNullOrWhiteSpace(documentName))
            {
                return null;
            }

            RhinoDoc match = null;
            foreach (RhinoDoc doc in RhinoDoc.OpenDocuments())
            {
                if (!string.Equals(doc.Name, documentName, StringComparison.OrdinalIgnoreCase)) continue;

                if (match != null)
                {
                    ambiguous = true;
                    return null;
                }
                match = doc;
            }
            return match;
        }

        /// <summary>
        /// **全仓唯一允许读取当前活动文档的地方**,且只在**会话创建**这一刻发生:
        /// 用户发起 skill 会话时的意图就是"对我正看着的文档工作",这是目标的合法来源。
        /// 捕获后立刻登记运行时身份并随 TargetInfo 回报调用方,此后每次执行都按该 id 校验 —— 命中才跑,漂移即拒。
        /// 这与被删掉的「执行时静默回落 ActiveDoc」是两回事:那是每次执行重新猜目标且不告诉任何人。
        /// `TargetIsolationGuardTests` 会断言执行路径零 ActiveDoc、本捕获点**恰好一处**、且本文件不写文档用户文本。
        /// 无活动文档时返回 <see cref="Guid.Empty"/>,调用方须据此拒绝建会话(task 8.1h)。
        /// 调用方须在 UI 线程执行。
        /// </summary>
        public Guid CaptureSessionTargetDocument(out RhinoDoc captured)
        {
            captured = RhinoDoc.ActiveDoc;
            return captured == null ? Guid.Empty : Identities.IdFor(captured.RuntimeSerialNumber);
        }
    }
}
