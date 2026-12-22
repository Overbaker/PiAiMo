// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Grasshopper.PrinterForm;
using Grasshopper.Kernel;
using Rhino;
using System;
using System.Threading;
using AiMo.Core.Preview;
using AiMo.Core.ScriptInstance;


namespace AiMoCore
{
    public abstract partial class GHCSharpScriptInstance : ScriptInstanceBase
    {
        public GH_Component Component { get; private set; } = null;
        PrinterManager m_Printer = null;
        public ScriptReturnValue Result { get; protected set; } = ScriptReturnValue.None;
        internal void SetComponent(GH_Component component, PrinterManager printer)
        {
            m_Printer = printer;
            Component = component;
        }
        internal void ResetResult()
        {
            Result = ScriptReturnValue.None;
        }
        public abstract void SolveInstance();
        public virtual void OnLoad() { }
        public virtual void OnDelete() { }
        public virtual void BeforeSolveInstance() { }
        public virtual void AfterSolveInstance() { }

        #region TargetDocument


        #endregion




        public void Sleep(int milliSeconds)
        {
            Thread.Sleep(milliSeconds);
        }

        public void Print(string text)
        {
            m_Printer.Add(text);
        }
        public void Print(string content, params object[] args)
        {
            m_Printer.Add(content, args);
        }
        public void Print(object obj)
        {
            m_Printer.Add(obj);
        }
    }
}
