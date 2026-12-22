// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Operations;
using Grasshopper.Kernel;
using Grasshopper.Kernel.Data;
using Grasshopper.Kernel.Special;
using Grasshopper.Kernel.Types;
using System;
using System.Linq;

namespace AiMo.Grasshopper.Operations
{
    /// <summary>参数值与解算(4 条)。</summary>
    sealed class GhParameterSolutionOperations : OperationGroup<GhOperationContext>
    {
        protected override TargetScopeSelector Scope => TargetScopeSelector.GhDocument;

        // —— 参数 / 结果 ——

        public sealed class SetParameterParameters
        {
            public Guid InstanceId { get; set; }

            /// <summary>组件输入端口序号。参数对象(Slider/Panel)忽略此值。</summary>
            public int PortIndex { get; set; }

            /// <summary>标量值。数字给 Slider,文本给 Panel,布尔给 Toggle。</summary>
            public string Value { get; set; } = "";
        }

        public sealed class SetParameterResult
        {
            public bool Applied { get; set; }
            public string AppliedValue { get; set; } = "";
        }

        public sealed class GetParameterParameters
        {
            public Guid InstanceId { get; set; }
            public int PortIndex { get; set; }

            /// <summary>Read an output port (true) or an input port (false). Omitted = output.</summary>
            public bool? Output { get; set; }
        }

        public sealed class GetParameterResult
        {
            public string[] Values { get; set; } = Array.Empty<string>();
            public int Count { get; set; }
            public string TypeName { get; set; } = "";
            public bool Truncated { get; set; }
        }

        public sealed class SolutionParameters
        {
            /// <summary>
            /// 让全部对象过期后重算。false = 只重算已过期的部分。Omitted = false. gh_run_solution only;
            /// gh_expire_solution always expires every active object and ignores it.
            /// </summary>
            public bool? ExpireAll { get; set; }
        }

        public sealed class SolutionResult
        {
            public int ObjectCount { get; set; }
            public string[] Errors { get; set; } = Array.Empty<string>();
            public string[] Warnings { get; set; } = Array.Empty<string>();
        }

        // —— 注册 ——

        protected override void Register()
        {
            Add<SetParameterParameters, SetParameterResult>(
                "gh_set_parameter_value", "1.0.0", OperationMutability.Mutating,
                SetValue);

            Add<GetParameterParameters, GetParameterResult>(
                "gh_get_parameter_value", "1.1.0", OperationMutability.ReadOnly,
                GetValue);

            Add<SolutionParameters, SolutionResult>(
                "gh_run_solution", "1.1.0", OperationMutability.Mutating,
                (context, parameters) =>
                {
                    // 先开解算再解算。`AddDocument` 挂进来的文档默认 Enabled=false,
                    // 那时 NewSolution 静默 no-op —— 本操作会回报「成功」而一个组件都没跑。
                    // 这里是显式的「跑它」动词,开解算正是调用方要的。
                    GhDocumentActivation.EnableForSolving(context.Document);

                    // 同步解算:GH 的 NewSolution 在 UI 线程上是同步的,而咽喉点已经把我们放在 UI 线程上,
                    // 所以返回时解算已经做完 —— 报告里的错误/警告是这一轮的,不是上一轮的残留。
                    context.Document.NewSolution(parameters.ExpireAll == true);
                    return Collect(context);
                });

            Add<SolutionParameters, SolutionResult>(
                "gh_expire_solution", "1.1.0", OperationMutability.Mutating,
                (context, parameters) =>
                {
                    // 只过期不重算:调用方要连着改好几处时,一次次重算是纯浪费。
                    foreach (IGH_DocumentObject item in context.Document.Objects)
                    {
                        context.ThrowIfCancelled();
                        (item as IGH_ActiveObject)?.ExpireSolution(recompute: false);
                    }
                    return Collect(context);
                });
        }

        // —— 实现 ——

        /// <summary>
        /// 只受理**标量**赋值。批量数据树赋值不在对等范围内,而"把字符串塞进任意端口"会静默失败:
        /// GH 的输入端口在没有源的时候持有的是持久数据,类型不匹配时它保持旧值而不报错。
        /// 所以这里按对象类型分派,并回报实际生效的值供调用方核对。
        /// </summary>
        static SetParameterResult SetValue(GhOperationContext context, SetParameterParameters parameters)
        {
            IGH_DocumentObject item = context.Require(parameters.InstanceId);

            switch (item)
            {
                case GH_NumberSlider slider:
                    if (!decimal.TryParse(parameters.Value, out decimal number))
                    {
                        throw new ArgumentException($"'{parameters.Value}' is not a number; this is a slider.");
                    }
                    slider.SetSliderValue(Clamp(number, slider));
                    slider.ExpireSolution(recompute: false);
                    GhDocumentActivation.EnableThenNewSolution(context.Document);
                    return new SetParameterResult { Applied = true, AppliedValue = slider.CurrentValue.ToString() };

                case GH_BooleanToggle toggle:
                    if (!bool.TryParse(parameters.Value, out bool flag))
                    {
                        throw new ArgumentException($"'{parameters.Value}' is not a boolean; this is a toggle.");
                    }
                    toggle.Value = flag;
                    toggle.ExpireSolution(recompute: false);
                    GhDocumentActivation.EnableThenNewSolution(context.Document);
                    return new SetParameterResult { Applied = true, AppliedValue = flag.ToString() };

                case GH_Panel panel:
                    panel.UserText = parameters.Value;
                    panel.ExpireSolution(recompute: false);
                    GhDocumentActivation.EnableThenNewSolution(context.Document);
                    return new SetParameterResult { Applied = true, AppliedValue = parameters.Value };

                default:
                    return SetPersistentText(context, parameters);
            }
        }

        static decimal Clamp(decimal value, GH_NumberSlider slider) =>
            value < slider.Slider.Minimum ? slider.Slider.Minimum
            : value > slider.Slider.Maximum ? slider.Slider.Maximum
            : value;

        /// <summary>普通组件输入端口:走持久数据。端口已被连线时改它无效,故直接拒绝而不是假装成功。</summary>
        static SetParameterResult SetPersistentText(
            GhOperationContext context, SetParameterParameters parameters)
        {
            IGH_Component component = context.RequireComponent(parameters.InstanceId);
            if (parameters.PortIndex < 0 || parameters.PortIndex >= component.Params.Input.Count)
            {
                throw new ArgumentException(
                    $"{component.Name} has {component.Params.Input.Count} input port(s); index {parameters.PortIndex} is out of range.");
            }

            IGH_Param port = component.Params.Input[parameters.PortIndex];
            if (port.SourceCount > 0)
            {
                throw new ArgumentException(
                    $"Input '{port.Name}' is driven by {port.SourceCount} wire(s); disconnect it before setting a value.");
            }
            port.ClearData();
            if (!port.AddVolatileData(new GH_Path(0), 0, new GH_String(parameters.Value)))
            {
                throw new InvalidOperationException($"Input '{port.Name}' rejected the value.");
            }
            port.ExpireSolution(recompute: false);
            GhDocumentActivation.EnableThenNewSolution(context.Document);
            return new SetParameterResult { Applied = true, AppliedValue = parameters.Value };
        }

        static GetParameterResult GetValue(GhOperationContext context, GetParameterParameters parameters)
        {
            IGH_DocumentObject item = context.Require(parameters.InstanceId);

            IGH_Param port;
            if (item is IGH_Param single)
            {
                port = single;
            }
            else
            {
                IGH_Component component = context.RequireComponent(parameters.InstanceId);
                bool output = parameters.Output ?? true;
                var ports = output ? component.Params.Output : component.Params.Input;
                if (parameters.PortIndex < 0 || parameters.PortIndex >= ports.Count)
                {
                    throw new ArgumentException(
                        $"{component.Name} has {ports.Count} {(output ? "output" : "input")} port(s); index {parameters.PortIndex} is out of range.");
                }
                port = ports[parameters.PortIndex];
            }

            string[] values = port.VolatileData.AllData(skipNulls: true)
                .Take(CommonOperationDtos.DefaultPageSize)
                .Select(x => x?.ToString() ?? "")
                .ToArray();

            return new GetParameterResult
            {
                Values = values,
                Count = port.VolatileDataCount,
                TypeName = port.TypeName ?? "",
                Truncated = port.VolatileDataCount > values.Length,
            };
        }

        static SolutionResult Collect(GhOperationContext context) => new SolutionResult
        {
            ObjectCount = context.Document.ObjectCount,
            Errors = Messages(context, GH_RuntimeMessageLevel.Error),
            Warnings = Messages(context, GH_RuntimeMessageLevel.Warning),
        };

        static string[] Messages(GhOperationContext context, GH_RuntimeMessageLevel level) =>
            context.Document.Objects
                .OfType<IGH_ActiveObject>()
                .SelectMany(x => x.RuntimeMessages(level).Select(m => $"{x.Name}: {m}"))
                .Take(CommonOperationDtos.DefaultPageSize)
                .ToArray();
    }
}
