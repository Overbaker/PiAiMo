// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: 脚本分析/语法处理（SyntaxConvertResult）
// 评价: 解析职责明确
// 建议: 可补充枚举说明与使用场景
using AiMo.Common.Grasshopper;
using AiMo.Compile.Mode;
using AiMo.Compile.GHAiMo;

namespace AiMo.Compile.CodeScripts.Analysis
{
    public class SyntaxConvertResult
    {
        /// <summary>
        /// 本次转换的诊断语言,由调用方给定。
        ///
        /// 放在结果对象上而不是一路加参数:诊断分散在四个私有方法里,而它们本来就都拿着这个结果。
        /// 不给它一个来源,就只能读进程全局标志 —— 于是英文请求会拿到中文诊断,
        /// 而编辑器切一次语言会影响到另一次并发编译。
        /// </summary>
        public bool LangInCN { get; init; } = true;

        public string PrintInformation { get; set; } = "";
        public bool Result { get; set; } = false;
        public string[] ReferenceDirectives { get; set; } = Array.Empty<string>();
        public List<string> Usings { get; } = new List<string>();
        public List<string> Mains { get; } = new List<string>();
        public List<string> Functions { get; } = new List<string>();
        public List<string> Classes { get; } = new List<string>();
        public bool HasNameSpace { get; set; } = false;
        public ScriptComplileMode CompileMode { get; set; } = ScriptComplileMode.RhinoScript;
        public GhParameterDescriptor[] GH_ParameterInfo { get; set; } = Array.Empty<GhParameterDescriptor>();
        public bool HasPublicCustomizedClasses { get; set; } = false;
    }
}
