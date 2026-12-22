// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Collections.ObjectModel;
using System.Text;
using AiMo.Common.Execution;
using AiMo.Common.Transport;
using Newtonsoft.Json;

namespace AiMo.Common.Router
{
    /// <summary>
    /// 第一跳协议(v2 JSON 帧)。**复用**第二跳的分帧(4 字节小端长度前缀 + UTF-8)与
    /// <see cref="ControlJson"/> 的序列化规则(拒未知字段、递归拒重复键、枚举只收字符串)——
    /// 两套写法必然长歪,而长歪的那一侧会安静地接受本该拒绝的帧。
    ///
    /// **动词分离是安全边界,不是整洁**:宿主面的 <c>CreateSession</c> / <c>ResumeSession</c>
    /// 不在这里,客户端因此无法绕过 router 直接向宿主要一条会话管道去跑任意代码。
    /// </summary>
    public static class RouterControlPipeProtocol
    {
        public const int Version = 3;

        // —— 客户端面动词 ——
        public const string ExecuteVerb = "Execute";
        public const string ComposeVerb = "Compose";

        /// <summary>一次调用跑一串步骤。步骤可混排 Operation 与两条代码 lane。</summary>
        public const string SequenceVerb = "Sequence";
        public const string GetRunVerb = "GetRun";
        public const string CancelRunVerb = "CancelRun";
        public const string StatusVerb = "Status";
        public const string ListInstancesVerb = "ListInstances";

        /// <summary>
        /// Router **自己**那份算子目录的发现面。
        ///
        /// 它与插件侧的 <c>describe_capabilities</c> **操作**是两件事,不是一件事的两种叫法:
        /// <c>CapabilityRegistry</c> 是进程内静态汇总点,跨进程聚合在当前架构下做不到,
        /// 于是 router 本地执行的算子**永远不会**出现在插件那份清单里。两个发现面各自
        /// 诚实地只说自己那一份,不假装聚合 —— 一个撒谎的聚合面比两个诚实的面坏得多。
        /// </summary>
        public const string DescribeCapabilitiesVerb = "DescribeCapabilities";

        /// <summary>
        /// host-integration 12.1 (audit I3): one host lane's catalog over the host control plane, forwarded to the named
        /// instance. Payload <see cref="RouterRequestFrame.DescribeLane"/>; answer is a <see cref="Capabilities"/> frame.
        /// The plugin-side <c>describe_capabilities</c> operation stays as a compatibility alias for older Routers/hosts.
        /// </summary>
        public const string DescribeLaneVerb = "DescribeLane";

        /// <summary>单个文本载荷的上限。分帧上限是 16 MiB,载荷收得更紧,免得一个请求就把帧吃满。</summary>
        public const int MaxPayloadBytes = 4 * 1024 * 1024;

        /// <summary>
        /// 一次序列的步数上限。它与 <see cref="MaxDeadlineHorizon"/> 是同一件事的两面:
        /// 序列全程占着一个活跃名额,步数无界就等于把并发上限交给调用方定。
        /// </summary>
        public const int MaxSequenceSteps = 64;

        /// <summary>截止时间的上界。没有它,一个 <c>DeadlineUtc = 3000 年</c> 的请求会永久占住一个活跃名额。</summary>
        public static readonly TimeSpan MaxDeadlineHorizon = TimeSpan.FromMinutes(10);

        /// <summary>
        /// 请求自己的 <c>DeadlineUtc</c> 之外再留的排空余量,对应 wire-spec 的 <c>timeouts.drainMarginSeconds</c>。
        /// 它也是**已过期请求的兜底预算** —— 截止时间已过的请求仍需要这段时间把终态报告写出来,
        /// 否则它会被报成链路失败,而它其实只是晚了。
        /// </summary>
        public static readonly TimeSpan DrainMargin = TimeSpan.FromSeconds(5);

        /// <summary>
        /// 一个请求允许占用的时间预算。**两种传输绑定必须用同一份实现**。
        ///
        /// 曾经不是:命名管道加了 <see cref="DrainMargin"/>、远程链路没加,且过期兜底一边是 5 秒、
        /// 另一边是 1 毫秒 —— 于是同一个 near-deadline 请求在两条承载上会得到不同结果,
        /// 而 wire-spec 只描述了一种行为。两份「必须保持相等」的副本迟早会漂,所以这里只留一份。
        ///
        /// 用请求的截止时间而非一个固定值:固定值要么短于慢请求(把成功的运行报成超时),
        /// 要么长于快请求(卡住的连接白占一个槽位)。
        /// </summary>
        /// <remarks>
        /// 时钟是 <c>Func</c> 而不是取好的值 —— 无 deadline 的动词(<c>Status</c>/<c>ListInstances</c>)
        /// 根本用不到当前时间,先取好会让注入的测试时钟被白推进一格。
        /// 这不是洁癖:两种绑定都支持注入时钟,而「行为逐字未变」是这次收敛的硬要求。
        /// </remarks>
        public static TimeSpan BudgetFor(RouterRequestFrame frame, Func<DateTimeOffset> now)
        {
            if (frame == null) throw new ArgumentNullException(nameof(frame));
            if (now == null) throw new ArgumentNullException(nameof(now));

            DateTimeOffset deadline = frame.Verb switch
            {
                ExecuteVerb => frame.Execute?.Run?.DeadlineUtc ?? default,
                ComposeVerb => frame.Compose?.DeadlineUtc ?? default,
                SequenceVerb => frame.Sequence?.DeadlineUtc ?? default,
                _ => default,
            };
            if (deadline == default) return MaxDeadlineHorizon;

            TimeSpan remaining = deadline - now() + DrainMargin;
            return remaining > TimeSpan.Zero ? remaining : DrainMargin;
        }

        /// <summary>
        /// 客户端面动词全集。用只读集合而非 <c>static readonly string[]</c>:
        /// 后者只锁引用,**元素仍可被任意调用方改写**,而这是全进程共享的动词表。
        /// </summary>
        public static IReadOnlyList<string> KnownVerbs { get; } = new ReadOnlyCollection<string>(new[]
        {
            ExecuteVerb, ComposeVerb, SequenceVerb, GetRunVerb, CancelRunVerb, StatusVerb,
            ListInstancesVerb, DescribeCapabilitiesVerb, DescribeLaneVerb,
        });

        /// <summary>
        /// 宿主面动词。出现在 router 管道上即以稳定码拒绝 ——
        /// 静默当作未知动词也能挡住,但那样就分不清「客户端拼错了」与「客户端在试图直连宿主」。
        /// </summary>
        public static IReadOnlyList<string> HostOnlyVerbs { get; } = new ReadOnlyCollection<string>(new[]
        {
            ControlPipeProtocol.CreateSessionVerb, ControlPipeProtocol.ResumeSessionVerb,
        });

        public static bool IsKnownVerb(string verb)
        {
            for (int i = 0; i < KnownVerbs.Count; i++)
            {
                if (KnownVerbs[i] == verb) return true;
            }
            return false;
        }

        public static bool IsHostOnlyVerb(string verb)
        {
            for (int i = 0; i < HostOnlyVerbs.Count; i++)
            {
                if (HostOnlyVerbs[i] == verb) return true;
            }
            return false;
        }

        public static string Serialize(RouterRequestFrame frame) => ControlJson.Serialize(frame);

        public static string Serialize(RouterResponseFrame frame) => ControlJson.Serialize(frame);

        /// <summary>
        /// 解析一个请求帧。**不双读旧格式**:非 JSON 对象、V≠3、重复键、含注释一律拒绝。
        /// 动词的合法性由调用方判断 —— 未知动词与宿主面动词要给不同的码。
        /// </summary>
        public static bool TryParseRequest(string raw, out RouterRequestFrame frame) =>
            TryParseRequest(raw, out frame, out _);

        /// <summary>
        /// 解析一个请求帧,并区分**版本不符**与**根本读不懂**。
        ///
        /// 两者必须给不同的码:前者是"你的插件/客户端该升级了",后者是"这帧是坏的"。
        /// 合成一个码,一次版本不同步会被读成协议错误,而排查方向完全相反。
        /// </summary>
        public static bool TryParseRequest(string raw, out RouterRequestFrame frame, out string rejectionCode)
        {
            frame = new RouterRequestFrame();
            rejectionCode = ControlPipeProtocol.StatusUnknownRequest;

            if (!TryDeserializeStrict(raw, out RouterRequestFrame? parsed) || parsed == null) return false;
            if (parsed.V != Version)
            {
                rejectionCode = SkillErrorCodes.ProtocolVersionUnsupported;
                return false;
            }

            rejectionCode = "";
            frame = parsed;
            return true;
        }

        public static bool TryParseResponse(string raw, out RouterResponseFrame frame)
        {
            frame = new RouterResponseFrame();
            if (!TryDeserializeStrict(raw, out RouterResponseFrame? parsed) || parsed == null) return false;
            if (parsed.V != Version) return false;

            frame = parsed;
            return true;
        }

        public static RouterResponseFrame Error(Guid requestId, string code, string detail = "") =>
            new RouterResponseFrame
            {
                V = Version,
                RequestId = requestId,
                Kind = RouterResponseKind.Error,
                Code = code ?? "",
                Detail = detail ?? "",
            };

        public static RouterResponseFrame Result(Guid requestId, ExecutionReport report) =>
            new RouterResponseFrame
            {
                V = Version,
                RequestId = requestId,
                Kind = RouterResponseKind.Result,
                Code = report.Success ? "" : report.ErrorCode,
                Detail = report.Success ? "" : report.ErrorDetail,
                Execution = report,
            };

        public static RouterResponseFrame Result(Guid requestId, RouterSequenceResult sequence) =>
            new RouterResponseFrame
            {
                V = Version,
                RequestId = requestId,
                Kind = RouterResponseKind.Result,
                Code = sequence.Ok ? "" : sequence.ErrorCode,
                Detail = sequence.Ok ? "" : sequence.ErrorDetail,
                Sequence = sequence,
            };

        public static RouterResponseFrame Result(Guid requestId, RouterComposerResult composer) =>
            new RouterResponseFrame
            {
                V = Version,
                RequestId = requestId,
                Kind = RouterResponseKind.Result,
                Composer = composer,
            };

        public static RouterResponseFrame Status(Guid requestId, RouterStatus status) =>
            new RouterResponseFrame
            {
                V = Version,
                RequestId = requestId,
                Kind = RouterResponseKind.Status,
                Router = status,
            };

        public static RouterResponseFrame Instances(
            Guid requestId, System.Collections.Generic.List<HostInstanceDescriptor> instances) =>
            new RouterResponseFrame
            {
                V = Version,
                RequestId = requestId,
                Kind = RouterResponseKind.Status,
                Instances = instances,
            };

        /// <summary>
        /// <c>DescribeCapabilities</c> 的结果。与 <see cref="Instances"/> 同属 Status 一族:
        /// 它回答的是「router 现在能做什么」,不是某一次运行的结果。
        /// </summary>
        public static RouterResponseFrame Capabilities(
            Guid requestId, Operations.CapabilityCatalog capabilities) =>
            new RouterResponseFrame
            {
                V = Version,
                RequestId = requestId,
                Kind = RouterResponseKind.Status,
                Capabilities = capabilities,
            };

        public static RouterResponseFrame Status(Guid requestId, string code, RouterRunSnapshot? run = null) =>
            new RouterResponseFrame
            {
                V = Version,
                RequestId = requestId,
                Kind = RouterResponseKind.Status,
                Code = code ?? "",
                Run = run,
            };

        /// <summary>
        /// 请求约束。四条都不是形式主义:
        /// 空 <c>RunId</c> 让幂等与取消都无从下手;两个 4 MiB 上限挡住把 router 撑爆的载荷;
        /// **截止时间必须存在且有上界** —— 没有它,一次卡住的运行会永久占住一个活跃名额,
        /// 而活跃名额只有 16 个。
        /// </summary>
        public static bool ValidateExecute(
            SkillRunRequest? run, DateTimeOffset receivedAtUtc, out string code, out string detail)
        {
            code = SkillErrorCodes.InvalidRequest;
            detail = "";

            if (run == null)
            {
                detail = "Execute frame carries no run payload.";
                return false;
            }
            if (run.RunId == Guid.Empty)
            {
                detail = "RunId is required.";
                return false;
            }
            if (Utf8Length(run.FullCode) > MaxPayloadBytes)
            {
                detail = $"FullCode exceeds {MaxPayloadBytes} bytes.";
                return false;
            }
            if (run.Parameters != null && Utf8Length(run.Parameters.ToString(Formatting.None)) > MaxPayloadBytes)
            {
                detail = $"Parameters exceed {MaxPayloadBytes} bytes.";
                return false;
            }
            // A code package shares the single-run payload budget with its entry script.
            if (run.SupportFiles != null
                && !CodePackageSourceFile.Validate(run.SupportFiles, MaxPayloadBytes - Utf8Length(run.FullCode), out detail))
            {
                return false;
            }
            return ValidateDeadline(run.DeadlineUtc, receivedAtUtc, ref code, ref detail);
        }

        public static bool ValidateCompose(
            RouterComposeRequest? compose, DateTimeOffset receivedAtUtc, out string code, out string detail)
        {
            code = SkillErrorCodes.InvalidRequest;
            detail = "";

            if (compose == null)
            {
                detail = "Compose frame carries no payload.";
                return false;
            }
            if (compose.RunId == Guid.Empty)
            {
                detail = "RunId is required.";
                return false;
            }
            if (compose.Spec == null)
            {
                detail = "Compose frame carries no component spec.";
                return false;
            }
            if (Utf8Length(compose.Spec.ToString(Formatting.None)) > MaxPayloadBytes)
            {
                detail = $"Spec exceeds {MaxPayloadBytes} bytes.";
                return false;
            }
            return ValidateDeadline(compose.DeadlineUtc, receivedAtUtc, ref code, ref detail);
        }

        /// <summary>
        /// 序列帧的形状校验。**只查帧层能查的** —— 步骤内部的形状(算子步不得带代码等)由
        /// <c>SequenceRuntime</c> 在跑第一步之前统一查,不在这里做第二份。
        /// </summary>
        public static bool ValidateSequence(
            RouterSequenceRequest? sequence, DateTimeOffset receivedAtUtc, out string code, out string detail)
        {
            code = SkillErrorCodes.InvalidRequest;
            detail = "";

            if (sequence == null)
            {
                detail = "Sequence frame carries no payload.";
                return false;
            }
            if (sequence.RunId == Guid.Empty)
            {
                detail = "RunId is required.";
                return false;
            }
            if (sequence.Steps == null || sequence.Steps.Length == 0)
            {
                detail = "A sequence needs at least one step.";
                return false;
            }
            if (sequence.Steps.Length > MaxSequenceSteps)
            {
                detail = $"A sequence takes at most {MaxSequenceSteps} steps.";
                return false;
            }
            return ValidateDeadline(sequence.DeadlineUtc, receivedAtUtc, ref code, ref detail);
        }

        static bool ValidateDeadline(
            DateTimeOffset deadlineUtc, DateTimeOffset receivedAtUtc, ref string code, ref string detail)
        {
            if (deadlineUtc == default)
            {
                detail = "DeadlineUtc is required.";
                return false;
            }
            if (deadlineUtc <= receivedAtUtc)
            {
                code = SkillErrorCodes.RequestExpired;
                detail = deadlineUtc.ToString("o");
                return false;
            }
            if (deadlineUtc - receivedAtUtc > MaxDeadlineHorizon)
            {
                detail = $"DeadlineUtc is more than {MaxDeadlineHorizon.TotalMinutes:f0} minutes out.";
                return false;
            }
            return true;
        }

        static int Utf8Length(string? value) => value == null ? 0 : Encoding.UTF8.GetByteCount(value);

        static bool TryDeserializeStrict<T>(string raw, out T? value) where T : class
        {
            value = null;
            if (string.IsNullOrWhiteSpace(raw)) return false;

            // 必须是 JSON 对象:拒绝任何非对象顶层载荷。
            string trimmed = raw.TrimStart();
            if (trimmed.Length == 0 || trimmed[0] != '{') return false;

            if (ControlJson.HasDuplicateProperties(raw)) return false;

            try
            {
                value = JsonConvert.DeserializeObject<T>(raw, ControlJson.Settings);
                return value != null;
            }
            catch (JsonException)
            {
                return false;
            }
        }
    }
}
