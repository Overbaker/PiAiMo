// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: 编辑器启动时「打开哪份脚本」的判定。纯函数，不碰 WPF，Linux 可测。
using AiMo.Common.Grasshopper;
using AiMo.Compile.Mode;
using System.IO;

namespace AiMo.Compile.CodeScripts
{
    /// <summary>编辑器打开首个窗口时应当显示什么。</summary>
    public enum GhEditorStartupKind
    {
        /// <summary>随机示例。无宿主启动、Rhino lane、或调用方没给交接路径时走这条。</summary>
        Example = 0,

        /// <summary>空白骨架：调用方明确要求空脚本，或 GH 电池尚未持有任何脚本。</summary>
        Blank = 1,

        /// <summary>GH 电池交接过来的脚本。</summary>
        BatteryScript = 2,

        /// <summary>电池交接了，但读不出来。内容同 <see cref="Blank"/>，另带可见的失败原因。</summary>
        HandoffFailed = 3,
    }

    /// <summary>
    /// 读一份 GH 脚本交接包。抽成委托是为了让判定与磁盘解耦 —— 判定本身要能在没有文件系统的测试里跑。
    /// </summary>
    public delegate bool GhScriptPackageReader(string filePath, out GhScriptPackage package, out string error);

    /// <summary>
    /// <see cref="GhEditorStartup.Resolve"/> 的结果。判定与消费分离:这里只说"显示什么",
    /// 由 <see cref="ScriptSource"/> 决定怎么填，由编辑器决定怎么把 <see cref="Error"/> 说给用户听。
    /// </summary>
    public sealed class GhEditorStartupPlan
    {
        GhEditorStartupPlan(GhEditorStartupKind kind, GhScriptPackage? package, string handoffPath, string error)
        {
            Kind = kind;
            Package = package;
            HandoffPath = handoffPath;
            Error = error;
        }

        public GhEditorStartupKind Kind { get; }

        /// <summary>仅 <see cref="GhEditorStartupKind.BatteryScript"/> 非 null。</summary>
        public GhScriptPackage? Package { get; }

        /// <summary>交接文件路径。非电池路径为空串。</summary>
        public string HandoffPath { get; }

        /// <summary>仅 <see cref="GhEditorStartupKind.HandoffFailed"/> 非空:给用户看的失败原因。</summary>
        public string Error { get; }

        public static GhEditorStartupPlan Example() =>
            new GhEditorStartupPlan(GhEditorStartupKind.Example, null, "", "");

        public static GhEditorStartupPlan Blank() =>
            new GhEditorStartupPlan(GhEditorStartupKind.Blank, null, "", "");

        public static GhEditorStartupPlan BlankBattery(string handoffPath) =>
            new GhEditorStartupPlan(GhEditorStartupKind.Blank, null, handoffPath, "");

        public static GhEditorStartupPlan BatteryScript(GhScriptPackage package, string handoffPath) =>
            new GhEditorStartupPlan(GhEditorStartupKind.BatteryScript, package, handoffPath, "");

        public static GhEditorStartupPlan HandoffFailed(string handoffPath, string error) =>
            new GhEditorStartupPlan(GhEditorStartupKind.HandoffFailed, null, handoffPath, error);
    }

    /// <summary>
    /// 「双击 GH 电池打开编辑器时显示哪份脚本」的唯一判定。
    ///
    /// 先前这个判定散在 <see cref="ScriptSource"/> 的构造函数里,且依赖调用方传对一个可选参数 ——
    /// 2026-09 的重构把 WPF 全局改成显式入参时,唯一的调用点没跟着传,于是读交接包的分支**永远进不去**,
    /// 每次双击都落到随机示例。判定住在这里、由测试钉住,`WindowStarter` 退化成无逻辑可错的转发。
    /// </summary>
    public static class GhEditorStartup
    {
        /// <summary>按磁盘读交接包。区分「文件不在」与「内容不合法」——两者对用户是不同的故事。</summary>
        public static bool ReadFromDisk(string filePath, out GhScriptPackage package, out string error)
        {
            package = new GhScriptPackage();
            if (!File.Exists(filePath))
            {
                error = "handoff file does not exist";
                return false;
            }
            try
            {
                if (!GhScriptPackageIO.TryRead(filePath, out package))
                {
                    error = "handoff file is not a well-formed AiMo script package";
                    return false;
                }
            }
            catch (IOException ex)
            {
                error = "handoff file cannot be read: " + ex.Message;
                return false;
            }
            catch (UnauthorizedAccessException ex)
            {
                error = "handoff file cannot be read: " + ex.Message;
                return false;
            }
            error = "";
            return true;
        }

        /// <param name="ghPassedFilePath">GH 电池交接过来的脚本包路径;非电池启动为空串。</param>
        /// <param name="reader">读包的方式;null 取 <see cref="ReadFromDisk"/>。</param>
        public static GhEditorStartupPlan Resolve(
            ScriptComplileMode mode, string ghPassedFilePath, GhScriptPackageReader? reader = null)
        {
            // 非 GH lane,或宿主根本没交接 —— 示例代码是这条路径的既有行为,保留。
            if (mode != ScriptComplileMode.GrasshopperScript || string.IsNullOrEmpty(ghPassedFilePath))
            {
                return GhEditorStartupPlan.Example();
            }

            reader ??= ReadFromDisk;
            if (!reader(ghPassedFilePath, out GhScriptPackage package, out string error))
            {
                // **不回落到示例。** 电池已经说了"我交接了",读不出来是故障,要让用户看见,
                // 而不是拿一段与他的电池毫无关系的代码冒充。
                return GhEditorStartupPlan.HandoffFailed(ghPassedFilePath, error);
            }

            return IsBlank(package)
                ? GhEditorStartupPlan.BlankBattery(ghPassedFilePath)
                : GhEditorStartupPlan.BatteryScript(package, ghPassedFilePath);
        }

        /// <summary>
        /// 只看三段**代码**。using 不算内容:空电池的骨架本来就会带一组默认 using,
        /// 拿它判"有脚本"会把刚放下的电池误判成有代码。
        /// </summary>
        static bool IsBlank(GhScriptPackage package) =>
            !HasContent(package.Mains) && !HasContent(package.Functions) && !HasContent(package.Classes);

        static bool HasContent(string[]? lines)
        {
            if (lines == null) return false;
            foreach (string line in lines)
            {
                if (!string.IsNullOrWhiteSpace(line)) return true;
            }
            return false;
        }
    }
}
