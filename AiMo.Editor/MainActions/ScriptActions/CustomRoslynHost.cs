// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: 脚本动作控制（CustomRoslynHost）
// 评价: 流程清晰
// 建议: 可增加链路日志
using Microsoft.CodeAnalysis.Diagnostics;
using RoslynPad.Roslyn;
using System.Collections.Immutable;
using System.Reflection;

namespace AiMo.Editor.MainActions.ScriptActions
{
    class CustomRoslynHost(RoslynHostReferences? references = null, ImmutableHashSet<string>? disabledDiagnostics = null) : RoslynHost(AdditionalAssemblies, references, disabledDiagnostics)
    {

        static HashSet<Assembly> AdditionalAssemblies => new HashSet<Assembly>
            {
                Assembly.Load("RoslynPad.Roslyn.Windows"),
                Assembly.Load("RoslynPad.Editor.Windows")
            };

        private bool _addedAnalyzers = false;

        //public CustomRoslynHost(IEnumerable<Assembly>? additionalAssemblies = null, RoslynHostReferences? references = null, ImmutableHashSet<string>? disabledDiagnostics = null, ImmutableArray<string>? analyzerConfigFiles = null) 
        //    : base(additionalAssemblies, references, disabledDiagnostics, analyzerConfigFiles)
        //{

        //}

        protected override IEnumerable<AnalyzerReference> GetSolutionAnalyzerReferences()
        {
            if (!_addedAnalyzers)
            {
                _addedAnalyzers = true;
                return base.GetSolutionAnalyzerReferences();
            }
            return Enumerable.Empty<AnalyzerReference>();
        }
    }
}
