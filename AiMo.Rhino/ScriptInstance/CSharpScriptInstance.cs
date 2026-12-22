// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: 脚本实例基类，负责生命周期、打印输出与链接选择。
// 评价: 生命周期钩子清晰，调试输出封装完整。
// 建议: 可考虑将打印与选择模块进一步解耦，便于测试。
using AiMo.Common.Abstractions;
using AiMo.Rhino.ScriptInstance.LinkSelect;
using Rhino;
using System;
using System.Collections;
using AiMo.Core.Preview;
using AiMo.Core.ScriptInstance;

namespace AiMoCore
{
    public abstract partial class CSharpScriptInstance : ScriptInstanceBase, IDisposable
    {
        Linker SelLinker { get; }
        bool onLoadInvoked;

        public CSharpScriptInstance()
        {
            SelLinker = new Linker();
            // OnLoad 不在此处调用:它可能 Bake/Redraw,而目标文档要到 SetTargetDocument 之后才可用。
            // 构造期调用会让这些操作拿不到目标而抛,再被 catch 静默吞掉 —— 脚本的初始化就悄悄没执行。
            // 改为延迟到目标注入后、Main 之前跑,且仍只跑一次(见 InvokeOnLoadOnce)。
        }

        /// <summary>目标文档注入后、<see cref="Main"/> 之前调用一次;失败照旧只警告,不阻断本次执行。</summary>
        internal void InvokeOnLoadOnce()
        {
            if (onLoadInvoked)
            {
                return;
            }
            onLoadInvoked = true;
            try
            {
                OnLoad();
            }
            catch (Exception ex)
            {
                RhinoApp.WriteLine("警告：载入时OnLoad()代码运行出错：\n" + ex.ToString());
            }
        }

        public void Dispose()
        {
            SelLinker.Dispose();
            previewer.ClosePreview();
        }


        public void BeforeMain()
        {
            SelLinker.ResetGetOrder();
        }

        /// <summary>
        /// Override 这个函数，以在命令载入时只运行一次
        /// </summary>
        public virtual void OnLoad()
        {
        }
        ///// <summary>
        ///// 这个值指向是否需要运行在UI主线程。由编译时指定，默认不运行
        ///// </summary>
        //public virtual bool RunningInUIThread => false;

        public abstract ScriptReturnValue Main();

        #region Print
        public void Print(string text)
        {
            ToDebugPrint(text);
        }

        public void Print(string content, params object[] args)
        {
            ToDebugPrint(string.Format(content, args));
        }

        public void Print(object obj)
        {
            if (obj == null) ToDebugPrint("null");
            else if (obj is IEnumerable iEnumerable)
            {
                string name = iEnumerable.GetType().Name;
                name = name.Substring(0, name.Length - 2);

                string content = $"{name}" + " { ";
                int count = 0;
                foreach (object obj2 in iEnumerable)
                {
                    if (count == 0)
                    {
                        content += obj2.ToString();
                    }
                    else if (count < 10)
                    {
                        content += ", " + obj2.ToString();
                    }
                    else if (count == 10)
                    {
                        content += $", ......";
                    }
                    count++;
                }
                content += " } " + $" ({count})";
                ToDebugPrint(content);
            }
            else if (obj is string ss)
            {
                ToDebugPrint(ss);
            }
            else ToDebugPrint($"[{obj.GetType()}] {obj}");
        }

        void ToDebugPrint(string text)
        {
            if (debugPrinter == null)
            {
                RhinoApp.WriteLine("[AiMo Debug] " + text);
            }
            else debugPrinter.PrintDebug(text);
        }

        IDebugPrinter debugPrinter;
        internal void SetPrinter(IDebugPrinter printer)
        {
            debugPrinter = printer;
        }
        #endregion

        /// <summary>Link/Select 系列 helper 也是脚本侧 API，须与 <c>TargetDoc</c> 落在同一目标。</summary>
        protected override void OnTargetDocumentChanged(RhinoDoc document)
        {
            SelLinker.SetTargetDocument(document);
        }


    }
}




