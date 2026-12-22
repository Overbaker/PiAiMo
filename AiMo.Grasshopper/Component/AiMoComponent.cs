// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Naming;
using AiMo.Grasshopper.Connector;
using Grasshopper;
using GH_IO.Serialization;
using Grasshopper.GUI;
using Grasshopper.GUI.Canvas;
using Grasshopper.Kernel;
using Grasshopper.Kernel.Parameters;
using Rhino;
using Rhino.Geometry;
using System;
using System.Drawing;
using System.Windows.Forms;

namespace AiMo.Grasshopper.Component
{
    public class AiMoComponent : GH_Component, IGH_VariableParameterComponent
    {
        public static readonly Guid TypeGuid = new Guid("8c51ec38-7255-495a-8bcc-ec4be09116ab");

        public string CurrentCode => Runner.CurrentScript.AllCode();
        ScriptRunner Runner { get; }
        public bool HasSharedPublicClass => Runner.CurrentScript.HasPublicCustomizedClasses;
        public string CurrentDllFilePath => Runner.CurrentDllFilePath;
        public string ShortInstanceId => ComponentDisplayLabelHelper.GetShortInstanceId(InstanceGuid);
        public string DisplayTag => ComponentDisplayLabelHelper.FormatDisplayTag(InstanceGuid, Runner.DisplayLabel, "AiMoGH");
        public AiMoComponent()
          : base("AiMo C#", "C#",
            "AiMo C# Component conecting to AiMo Scripts",
            "Maths", "Script")
        {
            Runner = new ScriptRunner(this);
        }

        public override GH_Exposure Exposure => GH_Exposure.secondary;

        public override void CreateAttributes()
        {
            m_attributes = new AiMoComponentAttributes(this);
        }

        internal void OpenAiMoScriptsWindow()
        {
            Runner.ShowAiMoEditWindow();
        }

        /// <summary>
        /// 在本组件右侧再放一个 AiMoGH（人用：想在同一画布上多放一个脚本节点）。
        /// 它曾是「系统状态电池」派生工作组件的入口；状态电池 2026-09-03 退役后，它只是一个普通的便利菜单。
        /// </summary>
        bool TryCreateWorkAiMoComponent(out AiMoComponent workComponent)
        {
            workComponent = null;
            GH_Document document = OnPingDocument();
            if (document == null)
            {
                RhinoApp.WriteLine("Cannot create a work AiMoGH because this component is not attached to a Grasshopper document.");
                return false;
            }

            IGH_DocumentObject documentObject = Instances.ComponentServer.EmitObject(TypeGuid);
            if (!(documentObject is AiMoComponent component))
            {
                RhinoApp.WriteLine("Cannot emit a new work AiMoGH component.");
                return false;
            }

            component.CreateAttributes();
            PointF pivot = Attributes?.Pivot ?? new PointF(120f, 120f);
            component.Attributes.Pivot = new PointF(pivot.X + 220f, pivot.Y);
            document.AddObject(component, false, document.Objects.Count);
            workComponent = component;
            RhinoApp.WriteLine($"Created work AiMoGH {component.InstanceGuid} next to {InstanceGuid}.");
            return true;
        }

        internal void CopyInstanceGuidToClipboard()
        {
            try
            {
                Clipboard.SetText(InstanceGuid.ToString());
                RhinoApp.WriteLine($"Copied AiMoGH InstanceGuid: {DisplayTag} -> {InstanceGuid}");
            }
            catch (Exception ex)
            {
                RhinoApp.WriteLine("Failed to copy AiMoGH InstanceGuid:\n" + ex);
            }
        }

        internal void CopyDocumentIdToClipboard()
        {
            try
            {
                GH_Document document = OnPingDocument();
                if (document == null)
                {
                    RhinoApp.WriteLine("Cannot copy AiMoGH document id because the component is not attached to a Grasshopper document.");
                    return;
                }

                Clipboard.SetText(document.DocumentID.ToString());
                RhinoApp.WriteLine($"Copied AiMoGH document id: {document.DocumentID}");
            }
            catch (Exception ex)
            {
                RhinoApp.WriteLine("Failed to copy AiMoGH document id:\n" + ex);
            }
        }

        internal void CopySkillTargetToClipboard()
        {
            try
            {
                GH_Document document = OnPingDocument();
                if (document == null)
                {
                    RhinoApp.WriteLine("Cannot copy AiMoGH skill target because the component is not attached to a Grasshopper document.");
                    return;
                }

                string target = $"documentId={document.DocumentID};instanceId={InstanceGuid}";
                Clipboard.SetText(target);
                RhinoApp.WriteLine($"Copied AiMoGH skill target: {target}");
            }
            catch (Exception ex)
            {
                RhinoApp.WriteLine("Failed to copy AiMoGH skill target:\n" + ex);
            }
        }

        public override void AppendAdditionalMenuItems(ToolStripDropDown menu)
        {
            Menu_AppendItem(menu, "Create Work AiMoGH", (sender, args) => TryCreateWorkAiMoComponent(out AiMoComponent _));
            Menu_AppendItem(menu, "Copy InstanceGuid", (_, __) => CopyInstanceGuidToClipboard());
            Menu_AppendItem(menu, "Copy Document ID", (_, __) => CopyDocumentIdToClipboard());
            Menu_AppendItem(menu, "Copy Skill Target", (_, __) => CopySkillTargetToClipboard());
            Menu_AppendItem(menu, "Show Print Window", Runner.Printer.ShowWindow);
            base.AppendAdditionalMenuItems(menu);
        }

        // 占位端口必须是**通用**类型,不能是 Geometry。
        // Number Slider 输出 GH_Number,转不成 IGH_GeometricGoo —— 于是刚放下的电池接一个滑块就报
        // 数据转换失败,而这恰恰是用户拿到电池后的第一个动作。原生 GH 的 C# 电池占位口是泛型的,
        // 正是同一个道理。脚本装载成功后这些口会被 VariableParameterMaintenance 按声明类型替换。
        protected override void RegisterInputParams(GH_InputParamManager pManager)
        {
            pManager.AddGenericParameter("Empty Code", "Empty Code", "Empty Code", GH_ParamAccess.tree);
            pManager[0].Optional = true;
        }

        protected override void RegisterOutputParams(GH_OutputParamManager pManager)
        {
            pManager.AddGenericParameter("Empty Code", "Empty Code", "Empty Code", GH_ParamAccess.tree);
        }

        public override void AddedToDocument(GH_Document document)
        {
            base.AddedToDocument(document);
            Runner.RegisterWithSessionHost(document);
        }

        public override void RemovedFromDocument(GH_Document document)
        {
            base.RemovedFromDocument(document);
            Runner.UnregisterFromSessionHost(document);
            Runner.Dispose();
        }

        public override BoundingBox ClippingBox
        {
            get
            {
                BoundingBox m_clippingBox = Runner.ClippingBox;
                if (m_clippingBox.IsValid) return m_clippingBox;

                m_clippingBox = BoundingBox.Empty;
                foreach (IGH_Param param in Params)
                {
                    if (param.SourceCount <= 0 && param is IGH_PreviewObject iGH_PreviewObject && !iGH_PreviewObject.Hidden && iGH_PreviewObject.IsPreviewCapable)
                    {
                        m_clippingBox.Union(iGH_PreviewObject.ClippingBox);
                    }
                }
                return m_clippingBox;
            }
        }

        public override void DrawViewportMeshes(IGH_PreviewArgs args)
        {
            if (!Locked) Runner.DrawViewportMeshes(args);
            if (Runner.DrawViewportMeshesBase) base.DrawViewportMeshes(args);
        }

        public override void DrawViewportWires(IGH_PreviewArgs args)
        {
            if (!Locked) Runner.DrawViewportWires(args);
            if (Runner.DrawViewportWiresBase) base.DrawViewportWires(args);
        }

        protected override void BeforeSolveInstance()
        {
            if (m_IsEmptyCode)
            {
                Message = "Double Click to Script !!!";
            }
            Runner.BeforeSolveInstance();
        }

        protected override void SolveInstance(IGH_DataAccess DA)
        {
            Runner.SolveInstance(DA);
        }

        protected override void AfterSolveInstance()
        {
            Runner.AfterSolveInstance();
        }

        #region AttributesExtension

        public void ComponentAdditionalLayout(RectangleF bounds)
        {
            Runner.ComponentAdditionalLayout(bounds);
        }

        public void ComponentAdditionalRender(GH_Canvas canvas, Graphics graphics)
        {
            Runner.ComponentAdditionalRender(canvas, graphics);
        }

        public bool ComponentAdditionalIsPickRegion(PointF point)
        {
            return Runner.ComponentAdditionalIsPickRegion(point);
        }

        public GH_ObjectResponse ComponentAdditionalRespondToMouseDown(GH_Canvas sender, GH_CanvasMouseEvent e)
        {
            return Runner.ComponentAdditionalRespondToMouseDown(sender, e, ((AiMoComponentAttributes)m_attributes).RespondToMouseDownBase);
        }

        public GH_ObjectResponse ComponentAdditionalRespondToMouseMove(GH_Canvas sender, GH_CanvasMouseEvent e)
        {
            return Runner.ComponentAdditionalRespondToMouseMove(sender, e, ((AiMoComponentAttributes)m_attributes).RespondToMouseMoveBase);
        }

        public GH_ObjectResponse ComponentAdditionalRespondToMouseUp(GH_Canvas sender, GH_CanvasMouseEvent e)
        {
            return Runner.ComponentAdditionalRespondToMouseUp(sender, e, ((AiMoComponentAttributes)m_attributes).RespondToMouseUpBase);
        }

        #endregion

        #region Parameters Control

        bool IGH_VariableParameterComponent.CanInsertParameter(GH_ParameterSide side, int index)
        {
            return false;
        }

        bool IGH_VariableParameterComponent.CanRemoveParameter(GH_ParameterSide side, int index)
        {
            return false;
        }

        IGH_Param IGH_VariableParameterComponent.CreateParameter(GH_ParameterSide side, int index)
        {
            return new Param_GenericObject();
        }

        bool IGH_VariableParameterComponent.DestroyParameter(GH_ParameterSide side, int index)
        {
            return true;
        }

        bool m_IsEmptyCode = true;
        internal void VariableParameterMaintenance()
        {
            if (Runner?.GetNewScriptParamInfo(out ParamInfo[] inputs, out ParamInfo[] outputs) ?? false)
            {
                m_IsEmptyCode = false;
                for (int i = 0; i < inputs.Length; i++)
                {
                    ParamInfo input = inputs[i];
                    if (i < Params.Input.Count)
                    {
                        if (ParamAnalyzer.IsDifferentType(input, Params.Input[i]))
                        {
                            Params.UnregisterInputParameter(Params.Input[i], true);
                            Params.RegisterInputParam(ParamAnalyzer.GetParam(input), i);
                        }
                    }
                    else
                    {
                        Params.RegisterInputParam(ParamAnalyzer.GetParam(input));
                    }
                }
                if (inputs.Length != Params.Input.Count)
                {
                    while (base.Params.Input.Count > inputs.Length)
                    {
                        base.Params.UnregisterInputParameter(base.Params.Input[base.Params.Input.Count - 1]);
                    }
                }
                for (int i = 0; i < inputs.Length; i++)
                {
                    IGH_Param param = Params.Input[i];
                    param.Name = inputs[i].FullName;
                    param.NickName = inputs[i].ParamName;
                    param.Access = inputs[i].Access;
                    param.Description = $"AiMo Input {param.Access} Param {param.TypeName} At Index {i:d3}";
                    param.Optional = true;
                }

                for (int i = 0; i < outputs.Length; i++)
                {
                    ParamInfo output = outputs[i];
                    if (i < Params.Output.Count)
                    {
                        if (ParamAnalyzer.IsDifferentType(output, Params.Output[i]))
                        {
                            Params.UnregisterOutputParameter(Params.Output[i], true);
                            Params.RegisterOutputParam(ParamAnalyzer.GetParam(output), i);
                        }
                    }
                    else
                    {
                        Params.RegisterOutputParam(ParamAnalyzer.GetParam(output));
                    }
                }
                if (outputs.Length != Params.Output.Count)
                {
                    while (base.Params.Output.Count > outputs.Length)
                    {
                        base.Params.UnregisterOutputParameter(base.Params.Output[base.Params.Output.Count - 1]);
                    }
                }
                for (int i = 0; i < outputs.Length; i++)
                {
                    IGH_Param param = Params.Output[i];
                    param.Name = outputs[i].FullName;
                    param.NickName = outputs[i].ParamName;
                    param.Access = outputs[i].Access;
                    param.Description = $"AiMo Ouput {param.Access} Param {param.TypeName} At Index {i:d3}";
                }
                Params.OnParametersChanged();
            }
        }

        public void RebuildIcon()
        {
            DestroyIconCache();
        }

        void IGH_VariableParameterComponent.VariableParameterMaintenance()
        {
            VariableParameterMaintenance();
        }

        #endregion

        public override Guid ComponentGuid => TypeGuid;
        protected override Bitmap Icon => Runner.Icon;

        public override bool Write(GH_IWriter writer)
        {
            Runner.Write(writer);
            return base.Write(writer);
        }

        public override bool Read(GH_IReader reader)
        {
            // 2026-09-03 之前的版本会写一个 "IsSystemStatusBattery" 布尔项（自动插入的系统状态电池）。
            // 状态电池已退役：读到该项一律**忽略**，旧文件里的那个组件从此就是一个普通的零端口工作组件，
            // 可以装任何脚本。不在这里删它 —— 改用户文件不是加载路径该做的事。
            if (!Runner.Read(reader, out string error))
            {
                AddRuntimeMessage(GH_RuntimeMessageLevel.Error, error);
            }
            else if (Runner.MissingCompiledAssembly)
            {
                // 存档带着脚本文本但没带 DLL 副本:双击仍可编辑,重跑一次即可恢复解算。
                AddRuntimeMessage(GH_RuntimeMessageLevel.Warning,
                    "The compiled assembly is missing from this file. The script is intact — open it and run once to rebuild.");
                Message = "Run once to rebuild";
            }
            return base.Read(reader);
        }
    }
}
