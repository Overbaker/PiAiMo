// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using AiMo.Common.Session;
using AiMo.Common.Transport;

namespace AiMo.Common.Targeting
{
    /// <summary>
    /// 一次执行目标的**显式、可读、自包含**引用。
    ///
    /// <code>
    /// aimo:rhino/h=8f3c1a2b/d=91ce77a0/t=-/s=4d2e0b19
    /// aimo:gh/h=8f3c1a2b/d=91ce77a0/t=5b7f2c31/s=4d2e0b19
    /// aimo:rhino/h=8f3c1a2b/d=-/t=-/s=4d2e0b19
    /// </code>
    ///
    /// 四段依次是宿主实例、文档、GH 组件、控制会话;不适用的段写 <c>-</c>。
    /// **段恒定出现、顺序固定** —— 省略可选段会让"非规范形式一律拒绝"变成一堆特例,
    /// 而多出的 4 个字符换来的是一条正则就能判死的文法。
    ///
    /// **自包含是硬要求**:Router 是非守护进程,一旦退出,任何查表状态都随之消失,
    /// 而 handle 的存在意义正是跨连接存活。因此这里不是查表键,是把身份直接写在串里。
    ///
    /// **它不是凭据。** 同一用户下任何进程都能拼出一个格式合法的 handle;
    /// 安全边界是管道 ACL 与宿主侧的绑定校验,不是这个串的不可猜测性。
    ///
    /// 各段截断到 8 位 hex 只用于寻址与人读。宿主在 resume 时用**完整身份**复核,
    /// 复核不过一律 <c>TargetChanged</c> —— 因此截断碰撞不会造成静默串台。
    /// </summary>
    public readonly struct TargetHandle : IEquatable<TargetHandle>
    {
        const string Scheme = "aimo:";
        const string RhinoKind = "rhino";
        const string GrasshopperKind = "gh";

        /// <summary>不适用的段。</summary>
        public const string Absent = "-";

        TargetHandle(TargetKind kind, string host, string document, string component, string session)
        {
            Kind = kind;
            Host = host;
            Document = document;
            Component = component;
            Session = session;
        }

        public TargetKind Kind { get; }

        /// <summary>宿主实例。<see cref="Absent"/> 不合法:没有它就无从定向到一个进程。</summary>
        public string Host { get; }

        public string Document { get; }

        public string Component { get; }

        /// <summary>控制会话。<see cref="Absent"/> 不合法:没有它 resume 就无从找回绑定。</summary>
        public string Session { get; }

        public bool IsEmpty => string.IsNullOrEmpty(Host);

        public bool HasDocument => Document != Absent;

        public bool HasComponent => Component != Absent;

        /// <summary>
        /// 构造一个规范 handle。
        ///
        /// 每一条校验都对应一个「<see cref="Format"/> 出来的串自己的 <see cref="TryParse"/> 不认」的形状 ——
        /// 工厂比解析器宽松,产出的就是格式非法的 handle,而它只会在下一跳解析处失败,离真正的原因已经很远。
        /// </summary>
        public static TargetHandle Create(
            TargetKind kind, Guid hostInstanceId, Guid documentId, Guid componentId, ControlSessionId session)
        {
            if (kind != TargetKind.Rhino && kind != TargetKind.Grasshopper)
            {
                throw new ArgumentOutOfRangeException(nameof(kind), kind, "Unknown target kind.");
            }
            if (hostInstanceId == Guid.Empty)
            {
                throw new ArgumentException("A target handle requires a host instance.", nameof(hostInstanceId));
            }

            string sessionShort = ShortOfSession(session);
            if (sessionShort == Absent)
            {
                throw new ArgumentException(
                    "A target handle requires a control session whose id starts with 8 hex digits.", nameof(session));
            }
            if (documentId == Guid.Empty && componentId != Guid.Empty)
            {
                throw new ArgumentException("A component requires a document.", nameof(componentId));
            }
            if (kind == TargetKind.Rhino && componentId != Guid.Empty)
            {
                throw new ArgumentException("Only a Grasshopper target carries a component.", nameof(componentId));
            }

            return new TargetHandle(
                kind,
                ShortId.Of(hostInstanceId),
                ShortOfGuid(documentId),
                ShortOfGuid(componentId),
                sessionShort);
        }

        public string Format()
        {
            if (IsEmpty) return "";
            return string.Concat(
                Scheme, KindToken(Kind),
                "/h=", Host,
                "/d=", Document,
                "/t=", Component,
                "/s=", Session);
        }

        public override string ToString() => Format();

        public static TargetHandle Parse(string? text)
        {
            if (!TryParse(text, out TargetHandle handle))
            {
                throw new FormatException($"Not a canonical AiMo target handle: '{text}'.");
            }
            return handle;
        }

        /// <summary>
        /// 严格解析。大小写、段序、段数、分隔符任一不符即失败,**不做宽容修正** ——
        /// 修正过的 handle 会指向一个调用方并没有打算指的目标,而那种错误极难在事后追查。
        /// </summary>
        public static bool TryParse(string? text, out TargetHandle handle)
        {
            handle = default;
            if (string.IsNullOrEmpty(text)) return false;

            string[] parts = text!.Split('/');
            if (parts.Length != 5) return false;

            if (!TryParseKind(parts[0], out TargetKind kind)) return false;
            if (!TryParseSegment(parts[1], "h=", out string host)) return false;
            if (!TryParseSegment(parts[2], "d=", out string document)) return false;
            if (!TryParseSegment(parts[3], "t=", out string component)) return false;
            if (!TryParseSegment(parts[4], "s=", out string session)) return false;

            // host 与 session 是 handle 的最小内容:少了任何一个都无法定向到一次会话。
            if (host == Absent || session == Absent) return false;

            // 组件属于画布,没有文档就没有组件。
            if (document == Absent && component != Absent) return false;

            // 只有 GH 目标才有组件。放过 `aimo:rhino/.../t=<hex>/...` 等于认下一个自相矛盾的 handle:
            // Rhino 侧没有任何东西能对上那个组件 id,而它会一路带到宿主才失败。
            if (kind == TargetKind.Rhino && component != Absent) return false;

            handle = new TargetHandle(kind, host, document, component, session);
            return true;
        }

        static bool TryParseKind(string part, out TargetKind kind)
        {
            kind = default;
            if (!part.StartsWith(Scheme, StringComparison.Ordinal)) return false;

            switch (part.Substring(Scheme.Length))
            {
                case RhinoKind: kind = TargetKind.Rhino; return true;
                case GrasshopperKind: kind = TargetKind.Grasshopper; return true;
                default: return false;
            }
        }

        static bool TryParseSegment(string part, string key, out string value)
        {
            value = "";
            if (!part.StartsWith(key, StringComparison.Ordinal)) return false;

            string raw = part.Substring(key.Length);
            if (raw != Absent && !ShortId.IsValid(raw)) return false;

            value = raw;
            return true;
        }

        static string KindToken(TargetKind kind)
        {
            return kind == TargetKind.Grasshopper ? GrasshopperKind : RhinoKind;
        }

        static string ShortOfGuid(Guid id)
        {
            return id == Guid.Empty ? Absent : ShortId.Of(id);
        }

        /// <summary>
        /// 会话 id 是不透明字符串(<c>New()</c> 产出 Guid 的 "N" 形式,但类型不保证)。
        /// 取前 8 位后必须**校验**而不是只小写化 —— 一个非 hex 的会话 id 截出来的前 8 位
        /// 会拼出一个格式非法的 handle,而它随后只会在解析处失败,离真正的原因已经很远。
        /// </summary>
        static string ShortOfSession(ControlSessionId session)
        {
            string value = session.Value ?? "";
            if (value.Length < ShortId.Length) return Absent;

            string candidate = value.Substring(0, ShortId.Length).ToLowerInvariant();
            return ShortId.IsValid(candidate) ? candidate : Absent;
        }

        public bool Equals(TargetHandle other)
        {
            return Kind == other.Kind
                && string.Equals(Host, other.Host, StringComparison.Ordinal)
                && string.Equals(Document, other.Document, StringComparison.Ordinal)
                && string.Equals(Component, other.Component, StringComparison.Ordinal)
                && string.Equals(Session, other.Session, StringComparison.Ordinal);
        }

        public override bool Equals(object? obj) => obj is TargetHandle other && Equals(other);

        /// <summary>
        /// 走 <see cref="StringComparer.Ordinal"/> 而不是 <c>string.GetHashCode(StringComparison)</c>：
        /// 后者是 .NET Core 独有的重载，net48 上没有。两者对序数比较给出的是同一份语义。
        /// </summary>
        public override int GetHashCode() => StringComparer.Ordinal.GetHashCode(Format());
    }
}
