// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Globalization;

// 🔴 **命名空间刻意是 AiMoCore，不跟随本工程的其余部分。**
//
// 它是**用户脚本的公开契约**:SKILL.md 写明脚本要 `using AiMoCore;` 并
// `public override ScriptReturnValue Main()`。M2 把这个类型从两个宿主各一份合并进
// AiMo.Core 时顺手把命名空间也统一成了 AiMo.Core.ScriptInstance —— 于是**每一段已有的
// 用户脚本**都以 CS0246 编不过。2026-08-30 由 5.8 真机抓到。
//
// M2 的判据写的是「拆工程时命名空间不动；合并才必须改调用方」。这条判据没错，
// 错在漏算了一类调用方:**用户脚本不在仓里，改了没人会红**。
// 脚本直接命名的类型只有三个 —— CSharpScriptInstance / GHCSharpScriptInstance（在各自插件里，
// 本就是 AiMoCore）与本类型。要动它，得先改 SKILL.md 并接受既有脚本失效。
namespace AiMoCore
{
    /// <summary>
    /// Rhino 脚本允许返回的受限结果类型，避免直接暴露 RhinoCommon 对象。
    /// </summary>
    public struct ScriptReturnValue
    {
        ScriptReturnValue(string typeName, string text)
        {
            TypeName = string.IsNullOrWhiteSpace(typeName) ? "null" : typeName;
            Text = text ?? "";
        }

        public string TypeName { get; }
        public string Text { get; }

        public static ScriptReturnValue None => new ScriptReturnValue("null", "");

        public static implicit operator ScriptReturnValue(string value)
        {
            return value == null ? None : new ScriptReturnValue("string", value);
        }

        public static implicit operator ScriptReturnValue(bool value)
        {
            return new ScriptReturnValue("bool", value ? "true" : "false");
        }

        public static implicit operator ScriptReturnValue(int value)
        {
            return new ScriptReturnValue("int", value.ToString(CultureInfo.InvariantCulture));
        }

        public static implicit operator ScriptReturnValue(double value)
        {
            return new ScriptReturnValue("double", value.ToString(CultureInfo.InvariantCulture));
        }

        public string GetResultType()
        {
            return string.IsNullOrWhiteSpace(TypeName) ? "null" : TypeName;
        }

        public string GetResultText()
        {
            return Text ?? "";
        }
    }
}
