// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;

namespace AiMo.Common.Grasshopper
{
    /// <summary>
    /// AiMoWindows 与 AiMo.Grasshopper 之间共享的 GH 脚本分段包(取代 GHScriptSource 的传输/缓存表示)。
    /// </summary>
    public sealed class GhScriptPackage
    {
        public string[] Usings { get; set; } = Array.Empty<string>();
        public string[] Mains { get; set; } = Array.Empty<string>();
        public string[] Functions { get; set; } = Array.Empty<string>();
        public string[] Classes { get; set; } = Array.Empty<string>();
        public string[] ExternalReferences { get; set; } = Array.Empty<string>();
        public GhParameterDescriptor[] Parameters { get; set; } = Array.Empty<GhParameterDescriptor>();
        public bool HasPublicCustomizedClasses { get; set; }
        public string DisplayLabel { get; set; } = "";
    }
}
