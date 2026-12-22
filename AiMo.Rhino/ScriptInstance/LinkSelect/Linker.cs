// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: Link 选择管理器，维护关联项并驱动更新。
// 评价: 更新触发与窗口管理逻辑完整。
// 建议: 可考虑线程安全与事件解绑的防重入处理。
using AiMo.Rhino.Main;
using Rhino;
using Rhino.Commands;
using Rhino.DocObjects;
using System;
using System.Collections.Generic;
using System.Threading;

namespace AiMo.Rhino.ScriptInstance.LinkSelect
{
    class Linker : IDisposable
    {
        public List<LinkedItemBase> Items { get; } = new List<LinkedItemBase>();

        /// <summary>本 run 的目标文档。由 <c>CSharpScriptInstance.SetTargetDocument</c> 下发,再传给各 Link item。</summary>
        RhinoDoc TargetDocument { get; set; }

        /// <summary>
        /// 目标世代。每次目标真正变更就 +1;挂起的交互重跑在启动时捕获世代,
        /// 执行前若发现世代已变(新 run 重定向了这个复用实例)就整体作废 —— 否则 A 文档的事件会在 B 文档上重跑(task 8.1c7)。
        /// </summary>
        long targetGeneration;

        internal void SetTargetDocument(RhinoDoc document)
        {
            // 换了目标文档就必须清掉旧链接:对象 GUID 在"另存为"产生的副本里会保留,
            // 旧链接可能在新文档里静默解析到"对应但已分叉"的对象上。
            bool targetChanged = TargetDocument != null
                && document != null
                && TargetDocument.RuntimeSerialNumber != document.RuntimeSerialNumber;
            if (targetChanged)
            {
                foreach (LinkedItemBase item in Items)
                {
                    item.ClearLink();
                }
                RegisterdIds.Clear();
                m_NeedRunUpdate = false;
            }

            if (targetChanged || !ReferenceEquals(TargetDocument, document))
            {
                Interlocked.Increment(ref targetGeneration);
            }
            TargetDocument = document;
            // items 跨 run 复用,故每次都要重新下发,否则会留着上一个 run 的文档。
            foreach (LinkedItemBase item in Items)
            {
                item.TargetDocument = document;
            }
        }
        HashSet<Guid> RegisterdIds { get; } = new HashSet<Guid>();
        LinkedSelectForm ManagerForm { get; set; }
        public Linker()
        {
            RhinoDoc.AddRhinoObject -= RhinoDoc_ObjectChanged;
            RhinoDoc.DeleteRhinoObject -= RhinoDoc_ObjectChanged;

            RhinoDoc.AddRhinoObject += RhinoDoc_ObjectChanged;
            RhinoDoc.DeleteRhinoObject += RhinoDoc_ObjectChanged;

            Command.EndCommand -= Command_EndCommand;
            Command.EndCommand += Command_EndCommand;

            // 目标文档被关掉后,RhinoDoc 引用仍非空但已失效:对它做对象表操作或 ExecuteCommand
            // 会打在一个不存在的文档上。订阅关闭事件,把目标与挂起的重跑一并放掉(task 8.1c8)。
            RhinoDoc.CloseDocument -= RhinoDoc_CloseDocument;
            RhinoDoc.CloseDocument += RhinoDoc_CloseDocument;
        }

        void RhinoDoc_CloseDocument(object sender, DocumentEventArgs e)
        {
            RhinoDoc target = TargetDocument;
            if (target == null || e?.Document == null || e.Document.RuntimeSerialNumber != target.RuntimeSerialNumber)
            {
                return;
            }
            Interlocked.Increment(ref targetGeneration);
            TargetDocument = null;
            m_NeedRunUpdate = false;
            foreach (LinkedItemBase item in Items)
            {
                item.ClearLink();
                item.TargetDocument = null;
            }
            RegisterdIds.Clear();
            ManagerForm?.Close();
            ManagerForm = null;
        }

        void Command_EndCommand(object sender, CommandEventArgs e)
        {
            if (m_NeedRunUpdate && e.CommandEnglishName != CSharpScriptCommand.Instance.EnglishName)
            {
                // 在**标脏这一刻**捕获目标与世代,不留到后台线程去读字段 —— 那期间目标可能已被新 run 换掉。
                RhinoDoc target = TargetDocument;
                long generation = Interlocked.Read(ref targetGeneration);
                m_NeedRunUpdate = false;
                if (target == null)
                {
                    return;
                }
                // 线程根部兜底 + 后台线程:与 task 8.9 同一条铁律 —— 插件不该有能力杀掉宿主,
                // 也不该让一个卡住的重跑拖住 Rhino 退出。
                new Thread(() => RunRerun(target, generation))
                {
                    IsBackground = true,
                    Name = "AiMo LinkSelect Rerun",
                }.Start();
            }
        }

        void RhinoDoc_ObjectChanged(object sender, RhinoObjectEventArgs e)
        {
            // AddRhinoObject/DeleteRhinoObject 是**静态、跨文档**事件。不按目标文档过滤,
            // 另一个打开文档里同 GUID 的对象(副本文档常保留 GUID)就会触发本目标上的重跑。
            if (!IsTargetDocumentEvent(e))
            {
                return;
            }
            if (m_UpdateOn && m_NoCommandExcuting)
            {
                if (RegisterdIds.Contains(e.ObjectId))
                {
                    m_NeedRunUpdate = true;
                }
            }
        }

        bool IsTargetDocumentEvent(RhinoObjectEventArgs e)
        {
            RhinoDoc target = TargetDocument;
            RhinoDoc eventDoc = e?.TheObject?.Document;
            // 目标未知或事件来源不可判定时一律不接:宁可漏一次重跑,也不在错误文档上跑脚本。
            return target != null
                && eventDoc != null
                && eventDoc.RuntimeSerialNumber == target.RuntimeSerialNumber;
        }
        void RunRerun(RhinoDoc target, long generation)
        {
            try
            {
                ExcuteCommand(target, generation);
            }
            catch (Exception ex)
            {
                RhinoApp.WriteLine($"AiMo: LinkSelect rerun stopped. {ex}");
            }
        }

        /// <summary>
        /// 交互重跑必须打回**捕获那一刻的目标文档**,且世代未变才执行:
        /// 若期间有新 run 重定向了这个复用实例(或目标被关闭),这次重跑就整体作废。
        /// </summary>
        void ExcuteCommand(RhinoDoc target, long generation)
        {
            m_NoCommandExcuting = false;
            try
            {
                if (Command.InCommand() || Interlocked.Read(ref targetGeneration) != generation)
                {
                    return;
                }
                RhinoApp.InvokeAndWait(new Action(() =>
                {
                    // 进 UI 线程后复验:世代与文档存活状态都可能在排队期间变化。
                    if (Interlocked.Read(ref targetGeneration) != generation || !IsOpen(target))
                    {
                        return;
                    }
                    RhinoApp.ExecuteCommand(target, CSharpScriptCommand.Instance.EnglishName);
                }));
                RhinoApp.InvokeOnUiThread(new Action(() => ManagerForm?.UpdateListItem()), null);
            }
            finally
            {
                m_NoCommandExcuting = true;
            }
        }

        static bool IsOpen(RhinoDoc document)
        {
            foreach (RhinoDoc open in RhinoDoc.OpenDocuments())
            {
                if (open.RuntimeSerialNumber == document.RuntimeSerialNumber) return true;
            }
            return false;
        }

        bool m_NeedRunUpdate = false;

        bool m_NoCommandExcuting = true;

        bool m_UpdateOn = false;
        public void StartUpdate()
        {
            m_UpdateOn = true;
        }

        public void StopUpdate()
        {
            m_UpdateOn = false;
        }

        bool RegisterItem(LinkType linkType, bool isMultiple, out LinkedItemBase obj)
        {
            bool re = false;
            if (Items.Count > getOrder)
            {
                re = GetItem(linkType, out obj);
            }
            else
            {
                LinkedItemBase created = isMultiple
                    ? (LinkedItemBase)new LinkedMultipleItem(linkType)
                    : new LinkedOneItem(linkType);
                created.TargetDocument = TargetDocument; // 新建的 item 立刻拿到当前目标
                Items.Add(created);
                ShowWindow();
                StartUpdate();
                obj = null;
            }
            getOrder++;
            if (getOrder > 100) throw new Exception("无法处理超过100个Link请求。");
            return re;
        }

        public void UpdateRegisteredIds()
        {
            RegisterdIds.Clear();
            foreach (LinkedItemBase itemBase in Items)
            {
                RegisterdIds.UnionWith(itemBase.AllIDs);
            }
        }

        public bool RegisterItem(LinkType linkType, out LinkedMultipleItem multipleLink)
        {
            bool re = RegisterItem(linkType, true, out LinkedItemBase itemBase);
            multipleLink = itemBase as LinkedMultipleItem;
            return re;
        }
        public bool RegisterItem(LinkType linkType, out LinkedOneItem oneLink)
        {
            bool re = RegisterItem(linkType, false, out LinkedItemBase itemBase);
            oneLink = itemBase as LinkedOneItem;
            return re;
        }

        void ShowWindow()
        {
            if (ManagerForm == null || ManagerForm.IsDisposed || ManagerForm.Disposing)
            {
                ManagerForm = new LinkedSelectForm(this);
                ManagerForm.Show();
                ManagerForm.BringToFront();
            }
            ManagerForm.UpdateListItem();
        }
        int getOrder = 0;
        //每次RunCommmand之前都需要清空Get
        public void ResetGetOrder()
        {
            getOrder = 0;
        }
        bool GetItem(LinkType linkType, out LinkedItemBase obj)
        {
            obj = null;
            if (Items.Count > getOrder)
            {
                LinkedItemBase linkedItem = Items[getOrder];
                if (linkedItem.CurrentLinkType == linkType && linkedItem.HasLinkedObject && linkedItem.GetLinkedGeometry())
                {
                    obj = linkedItem;
                    return true;
                }
            }
            return false;
        }

        public void Dispose()
        {
            RhinoDoc.AddRhinoObject -= RhinoDoc_ObjectChanged;
            RhinoDoc.DeleteRhinoObject -= RhinoDoc_ObjectChanged;
            RhinoDoc.CloseDocument -= RhinoDoc_CloseDocument;
            Command.EndCommand -= Command_EndCommand;
            ManagerForm?.Close();
        }
    }
}




