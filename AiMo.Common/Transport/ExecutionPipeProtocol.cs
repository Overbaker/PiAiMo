// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using AiMo.Common.Execution;

namespace AiMo.Common.Transport
{
    /// <summary>会话管道帧种类。取代旧的 <c>Connected</c>/<c>Run-CN-</c>/<c>Test Connected</c> 与哨兵前缀。</summary>
    public enum ExecutionPipeMessageKind
    {
        Handshake = 0,
        HostInfo = 1,
        Execute = 2,
        Print = 3,
        Report = 4,
        ScreenShot = 5,
        ScreenShotResult = 6,
    }

    /// <summary>
    /// 会话(执行)管道 v2 帧。一行一帧,JSON 单行编码(<see cref="ControlJson"/> 用 Formatting.None,
    /// 换行在字符串里被转义,故帧不会被折断)。
    /// </summary>
    public sealed class ExecutionPipeMessage
    {
        public int V { get; set; }
        public ExecutionPipeMessageKind Kind { get; set; }

        /// <summary><see cref="ExecutionPipeMessageKind.Execute"/>:客户端构造的完整执行请求(含 RunId/Kind/Target/DeadlineUtc)。</summary>
        public ExecutionRequest? Request { get; set; }

        /// <summary><see cref="ExecutionPipeMessageKind.Report"/>:执行侧产出的不可变终态报告。</summary>
        public ExecutionReport? Report { get; set; }

        /// <summary>Print 的文本 / ScreenShotResult 的 base64 图像。</summary>
        public string Text { get; set; } = "";

        public string HostVersion { get; set; } = "";
        public string[] HostAssemblyPaths { get; set; } = Array.Empty<string>();

        /// <summary>
        /// 宿主那一代的**核心 BCL 引用集**。与 <see cref="HostAssemblyPaths"/> 分开报:
        /// 后者是 RhinoCommon/Eto 这类宿主 SDK,前者是 mscorlib/System.Runtime 这类运行时底座。
        /// 编译方过去只能用**自己进程**的底座,那在 Router(net8)给 Rhino 7(net48)编译时是错的。
        /// 旧宿主不报 ⇒ 空数组,由编译方按 <see cref="HostRuntime"/> 决定回落还是失败。
        /// </summary>
        public string[] HostCoreAssemblyPaths { get; set; } = Array.Empty<string>();

        /// <summary>宿主运行时代次。旧宿主不报 ⇒ <see cref="Execution.HostRuntimeFlavor.Unknown"/>。</summary>
        public Execution.HostRuntimeFlavor HostRuntime { get; set; } = Execution.HostRuntimeFlavor.Unknown;

        /// <summary>握手回传的会话目标。执行侧据此校验漂移,客户端不自行编造目标。</summary>
        public Targeting.SkillRunTargetInfo? TargetInfo { get; set; }

        public int Width { get; set; }
        public int Height { get; set; }
    }

    /// <summary>
    /// 会话管道 v2 协议。**不双读旧格式** —— 旧的 5 字段 <c>Run-</c> 帧、base64 print 前缀、
    /// 私有分隔符与 EndFlag 全部删除,RunId/Kind/DeadlineUtc 自此由客户端端到端携带。
    /// </summary>
    public static class ExecutionPipeProtocol
    {
        public const int Version = 3;

        public static string Serialize(ExecutionPipeMessage message)
        {
            return ControlJson.Serialize(message);
        }

        public static bool TryParse(string raw, out ExecutionPipeMessage message)
        {
            message = new ExecutionPipeMessage();
            if (string.IsNullOrWhiteSpace(raw) || raw.TrimStart().Length == 0 || raw.TrimStart()[0] != '{')
            {
                return false;
            }
            ExecutionPipeMessage? parsed;
            try
            {
                parsed = ControlJson.Deserialize<ExecutionPipeMessage>(raw);
            }
            catch (Newtonsoft.Json.JsonException)
            {
                return false;
            }
            if (parsed == null || parsed.V != Version)
            {
                return false;
            }
            message = parsed;
            return true;
        }

        /// <summary>
        /// 握手帧里客户端声明的能力前缀。能力放进**既有**的 <see cref="ExecutionPipeMessage.Text"/>(握手时恒空)而不是新字段:
        /// 两端都以 ControlJson 拒绝未映射字段,新字段会让旧宿主拒掉整个握手;而旧宿主本就不读握手的 Text。
        /// </summary>
        public const string FeaturesPrefix = "features:";

        /// <summary>
        /// 客户端能读观测副作用字段(<see cref="EffectSet"/> 的 ModifiedCount / ObservedKinds …)。
        /// 与 <c>RouterStatus.ObservedEffectsFeature</c> 同名。未声明 ⇒ 宿主用 <see cref="EffectSet.ForPeer"/> 不发观测报告。
        /// </summary>
        public const string ObservedEffectsFeature = "ObservedEffects";

        /// <summary>本构建的客户端能力:用同一份 AiMo.Common 反序列化报告的客户端,天然认得这里列出的字段。</summary>
        static readonly string[] ClientFeatures = { ObservedEffectsFeature };

        public static string Handshake()
        {
            return Serialize(new ExecutionPipeMessage
            {
                V = Version,
                Kind = ExecutionPipeMessageKind.Handshake,
                Text = FeaturesPrefix + string.Join(",", ClientFeatures),
            });
        }

        /// <summary>握手帧是否声明了某项能力。旧客户端的握手 Text 为空 ⇒ 一律 false。</summary>
        public static bool OffersFeature(ExecutionPipeMessage handshake, string feature)
        {
            if (handshake == null || handshake.Kind != ExecutionPipeMessageKind.Handshake || string.IsNullOrEmpty(feature))
            {
                return false;
            }
            string text = handshake.Text ?? "";
            if (!text.StartsWith(FeaturesPrefix, StringComparison.Ordinal))
            {
                return false;
            }
            foreach (string offered in text.Substring(FeaturesPrefix.Length).Split(','))
            {
                if (string.Equals(offered.Trim(), feature, StringComparison.Ordinal))
                {
                    return true;
                }
            }
            return false;
        }

        /// <summary>
        /// 握手回执。**协议版本不为新增的两个字段上调**:上调会让新旧两端互相拒绝,
        /// 而正确的降级是让编译方按 <see cref="ExecutionPipeMessage.HostRuntime"/> 自行决定
        /// (Rhino 8 回落自身引用集并记录诊断;Rhino 7 以稳定错误码失败)。
        /// </summary>
        public static string HostInfo(
            string hostVersion,
            string[] hostAssemblyPaths,
            Targeting.SkillRunTargetInfo? targetInfo,
            string[]? hostCoreAssemblyPaths = null,
            Execution.HostRuntimeFlavor hostRuntime = Execution.HostRuntimeFlavor.Unknown)
        {
            return Serialize(new ExecutionPipeMessage
            {
                V = Version,
                Kind = ExecutionPipeMessageKind.HostInfo,
                HostVersion = hostVersion ?? "",
                HostAssemblyPaths = hostAssemblyPaths ?? Array.Empty<string>(),
                HostCoreAssemblyPaths = hostCoreAssemblyPaths ?? Array.Empty<string>(),
                HostRuntime = hostRuntime,
                TargetInfo = targetInfo,
            });
        }

        public static string Execute(ExecutionRequest request)
        {
            return Serialize(new ExecutionPipeMessage { V = Version, Kind = ExecutionPipeMessageKind.Execute, Request = request });
        }

        public static string Print(string text)
        {
            return Serialize(new ExecutionPipeMessage { V = Version, Kind = ExecutionPipeMessageKind.Print, Text = text ?? "" });
        }

        public static string Report(ExecutionReport report)
        {
            return Serialize(new ExecutionPipeMessage { V = Version, Kind = ExecutionPipeMessageKind.Report, Report = report });
        }

        public static string ScreenShot(int width, int height)
        {
            return Serialize(new ExecutionPipeMessage { V = Version, Kind = ExecutionPipeMessageKind.ScreenShot, Width = width, Height = height });
        }

        public static string ScreenShotResult(string base64Image)
        {
            return Serialize(new ExecutionPipeMessage
            {
                V = Version,
                Kind = ExecutionPipeMessageKind.ScreenShotResult,
                Text = base64Image ?? "",
            });
        }
    }
}
