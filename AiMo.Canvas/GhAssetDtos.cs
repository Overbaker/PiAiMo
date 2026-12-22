// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;

namespace AiMo.Common.Canvas
{
    /// <summary>
    /// 用途陈述的来源。归档里**不存在**"作者想干什么"这回事，任何用途文本都是事后补上的推断或人工记述，
    /// 因此来源必须跟着文本一起走 —— 少了它，生成的猜测与作者的原话在下游就无从分辨。
    /// </summary>
    public static class GhPurposeSource
    {
        public const string NotProvided = "NotProvided";

        public const string Generated = "Generated";

        public const string Human = "Human";
    }

    /// <summary>⛔ 本能力**不生成**用途，只提供存放与覆写；缺省即 <see cref="GhPurposeSource.NotProvided"/>。</summary>
    public sealed class GhPurpose
    {
        public string Text { get; set; } = "";

        public string Source { get; set; } = GhPurposeSource.NotProvided;

        public DateTimeOffset UpdatedAt { get; set; }
    }

    /// <summary>
    /// ⛔ 名字里的"候选"不是谦辞。入度 0 / 出度 0 是**结构性推断**，不是语义证明：
    /// 一个断开的控件、一个纯注释、一个被删了下游的残留电池，全都满足出度 0。
    /// 叫它"入口"会让调用方把结构事实当成作者意图。
    /// </summary>
    public sealed class GhInterface
    {
        public Guid[] EntryCandidates { get; set; } = Array.Empty<Guid>();

        public Guid[] ExitCandidates { get; set; } = Array.Empty<Guid>();
    }

    /// <summary>
    /// 一条库依赖。
    ///
    /// 🔴 <see cref="Name"/> 与 <see cref="AssemblyFullName"/> **必须同时保留**：实测存在两者不一致的库
    /// （`Name=Anemone` 而 `AssemblyFullName=Loop, Version=1.0.0.0`）。
    /// 用户认得的是前者，机器上要找的文件却是后者，只留一个就判不准"这台机器能不能跑这份定义"。
    /// </summary>
    public sealed class GhLibrary
    {
        /// <summary>
        /// ⛔ 为 <see cref="Guid.Empty"/> 表示**宿主核心库**（实测核心 Grasshopper 自身就以空 id 写入库表）。
        /// 这与 <see cref="WireObject.LibraryId"/> 为空的含义**不同** —— 后者是"归档没记这个对象的库归属"。
        /// 两件事，别用同一句话解释。
        /// </summary>
        public Guid Id { get; set; }

        public string Name { get; set; } = "";

        public string Author { get; set; } = "";

        public string Version { get; set; } = "";

        public string AssemblyFullName { get; set; } = "";

        public string AssemblyVersion { get; set; } = "";
    }

    /// <summary>分块的来源。它决定这个单元有多可信：作者亲手圈的，和我们按连通性算出来的，不是一回事。</summary>
    public static class GhUnitOrigin
    {
        public const string AuthorGroup = "AuthorGroup";

        public const string ConnectedComponent = "ConnectedComponent";

        public const string Ungrouped = "Ungrouped";
    }

    /// <summary>
    /// 组团单元 —— **代码书写时的逻辑参考，不是检索键**。`.gh` 的复用是整文档级的，
    /// 划糙了只是读起来费劲，不会导致检索失败。
    ///
    /// ⛔ **不得内嵌子 <see cref="GhUnit"/>**。`OperationSchema` 检测到递归类型会把该节点降级成弱类型
    /// `{"type":"object"}`，schema 就此对它失去约束力 —— 嵌套 group 只取最外层，二者在此恰好一致。
    /// </summary>
    public sealed class GhUnit
    {
        public Guid Id { get; set; }

        public string Name { get; set; } = "";

        public string Origin { get; set; } = GhUnitOrigin.Ungrouped;

        /// <summary>⛔ 允许同一个对象出现在多个单元里 —— group 可以重叠，唯一归属的约束不存在。</summary>
        public Guid[] MemberIds { get; set; } = Array.Empty<Guid>();

        public Guid[] LibraryIds { get; set; } = Array.Empty<Guid>();

        public Guid[] EntryCandidates { get; set; } = Array.Empty<Guid>();

        public Guid[] ExitCandidates { get; set; } = Array.Empty<Guid>();
    }

    /// <summary>
    /// L0 摘要：**由清单机械导出，零模型参与**。检索时先扫它，命中了再去取整份清单。
    /// </summary>
    public sealed class GhAssetDigest
    {
        public string FilePath { get; set; } = "";

        public string FileName { get; set; } = "";

        /// <summary>SHA-256 覆盖**文件原始字节**，小写十六进制。它同时充当新鲜度键：内容寻址，不依赖任何运行时状态。</summary>
        public string ContentHash { get; set; } = "";

        public string PurposeFirstLine { get; set; } = "";

        public int ObjectCount { get; set; }

        public int WireCount { get; set; }

        public int GroupCount { get; set; }

        public int LibraryCount { get; set; }

        /// <summary>
        /// ⛔ 它**不叫** `HasThirdParty`，也**不得**被解读为"用了非原生的东西"。
        /// 遗传算法优化与物理求解器被宿主硬编码为核心库、不带库归属，
        /// 该字段为 false **不代表**这份定义里全是可以用代码替代的东西。
        /// </summary>
        public bool HasNonCoreLibraries { get; set; }
    }

    /// <summary>
    /// L1 + L2 清单：选中某份 `.gh` 之后要细看的全部内容。
    ///
    /// 分层的用途完全不同，不要混：**文档级**（本类的标量与 <see cref="Libraries"/>）是**检索单元**，
    /// 回答"什么时候该调出这个 `.gh`"；**组团级**（<see cref="Units"/>）是**下钻内容**，
    /// 回答"照着它写代码时该看哪几块"。
    /// </summary>
    public sealed class GhAssetManifest
    {
        public string FilePath { get; set; } = "";

        public string FileName { get; set; } = "";

        public string ContentHash { get; set; } = "";

        public long FileSizeBytes { get; set; }

        public DateTimeOffset ModifiedAt { get; set; }

        public GhPurpose Purpose { get; set; } = new GhPurpose();

        public GhInterface Interface { get; set; } = new GhInterface();

        public GhLibrary[] Libraries { get; set; } = Array.Empty<GhLibrary>();

        public GhUnit[] Units { get; set; } = Array.Empty<GhUnit>();

        public WireGraphResult WireGraph { get; set; } = new WireGraphResult();

        public int ObjectCount { get; set; }

        public int WireCount { get; set; }

        public int GroupCount { get; set; }

        /// <summary>
        /// 因**在画布上不可见**（<c>Colour.A == 0</c>）而未计入 <see cref="Units"/> 的 group 数。
        /// ⛔ 必须报出来：调用方否则无法区分"这份定义没有分组"与"分组被我们抑制掉了"。
        /// </summary>
        public int SuppressedInvisibleGroupCount { get; set; }

        public string[] UnavailableFields { get; set; } = Array.Empty<string>();
    }
}
