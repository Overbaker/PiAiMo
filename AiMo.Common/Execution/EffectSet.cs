// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using Newtonsoft.Json;

namespace AiMo.Common.Execution
{
    /// <summary>
    /// 一次 run 对目标产生的副作用集合,由咽喉点从 pre/post 快照的**集合差**推导。
    ///
    /// 只报 created / deleted,**不报 modified**:原地变换复用同一 id,集合差本质上区分不了它,
    /// 而为此对全文档算指纹是每次调用的真实开销。上游 rhinomcp 出于同一理由也不报 modified。
    ///
    /// 计数恒为精确值;id 列表超过 <see cref="IdListCap"/> 时置空并标记截断 —— summarize-don't-enumerate,
    /// 一次大批量操作不该把调用方的上下文冲垮,但**计数不得因此失真**。
    /// </summary>
    public sealed class EffectSet
    {
        /// <summary>单类 id 列表的条数上限;超过则该列表为空、截断标记为真、计数仍精确。</summary>
        public const int IdListCap = 256;

        public Guid[] CreatedIds { get; set; } = Array.Empty<Guid>();
        public int CreatedCount { get; set; }
        public bool CreatedIdsTruncated { get; set; }

        public Guid[] DeletedIds { get; set; } = Array.Empty<Guid>();
        public int DeletedCount { get; set; }
        public bool DeletedIdsTruncated { get; set; }

        // —— 代码执行的观测字段(aimo-continuation-integrity D4)——
        //
        // 以下字段只由**事件观测**(Rhino 代码执行窗口,见 EffectObservation)填写;
        // 快照差(FromSnapshots,operation lane)不填,保持 null。**null 时不写出**:旧 Router 以
        // ControlJson 拒绝未映射字段,省略它们才能让 operation lane 的报告在新旧组合下逐字节不变
        // (与 HostDocumentDescriptor.FilePath 同一条兼容规则)。带观测字段的代码执行报告需与宿主同批升级 Router。
        //
        // 观测到的 id 列表与快照差的截断语义不同:超过 EffectObservation.IdListCap 时**保留前 N 条**
        // (按序数排序)并标记截断,而不是置空。计数恒为该类别观测到的净值。
        //
        // 🔴 任一对象类别列在 UnobservedKinds 里(或处理器中途失败)时,CountsReliable=false:净记账依赖
        // 成对的事件(新增后回滚删除、Replace 的 Delete+Add),漏掉一边就连下界都不是 —— 例如看到了 Add
        // 却漏了回滚的 Delete,会报 created 1 而真实净值是 0。此时计数**不可信**,既不读作 0 也不读作下界。
        //
        // 归属:观测的是**目标文档在执行窗口内**的变化(Attribution=document_window),不是执行出处 ——
        // 同一窗口内用户或其它插件对该文档的编辑也会计入。调用方应表述为「执行期间文档新增/删除/修改了 N 个对象」,
        // 而不是「脚本创建了 N 个对象」。

        /// <summary>原地修改(Replace / 属性修改)过的既有对象数;null = 本报告不含修改观测(快照差或旧宿主)。</summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)]
        public int? ModifiedCount { get; set; }

        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)]
        public Guid[]? ModifiedIds { get; set; }

        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)]
        public bool? ModifiedIdsTruncated { get; set; }

        /// <summary>该执行的副作用是否已由宿主一步回滚(RunUndoScope.Rollback 成功)。null = 未观测。</summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)]
        public bool? RolledBack { get; set; }

        /// <summary>存在一条已关闭、可一步撤销本执行的 undo 记录(UndoInfo.Complete)。null = 未观测。</summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)]
        public bool? UndoRecordComplete { get; set; }

        /// <summary>整个执行窗口内都在观测的变更类别(<see cref="ObservedEffectKinds"/>)。null = 不是观测报告。</summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)]
        public string[]? ObservedKinds { get; set; }

        /// <summary>未观测或观测失败的变更类别。含对象类别时计数不可信(见 <see cref="CountsReliable"/>)。</summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)]
        public string[]? UnobservedKinds { get; set; }

        /// <summary>
        /// 四类对象变更在整个窗口内都被观测到,计数是净事实。false = 计数不可信(不是下界、更不是 0)。null = 不是观测报告。
        /// </summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)]
        public bool? CountsReliable { get; set; }

        /// <summary>
        /// 观测归属(<see cref="EffectAttributions"/>)。<c>document_window</c> = 执行窗口内目标文档的全部变化,
        /// 可能包含同时发生的用户/插件编辑。null = 不是观测报告(快照差按 operation 咽喉点归属)。
        /// </summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)]
        public string? Attribution { get; set; }

        /// <summary>
        /// 旧 Router 以 ControlJson 拒绝未映射字段:对端未在握手中声明 <c>ObservedEffects</c> 时,观测报告整份不发
        /// (null = 未知),而不是剥掉观测字段后冒充一份按出处归属的快照差。非观测报告原样返回。
        /// </summary>
        public static EffectSet? ForPeer(EffectSet? effects, bool peerAcceptsObservedEffects)
        {
            if (effects == null || peerAcceptsObservedEffects) return effects;
            bool observed = effects.ModifiedCount != null || effects.ModifiedIds != null || effects.ModifiedIdsTruncated != null
                || effects.RolledBack != null || effects.UndoRecordComplete != null || effects.ObservedKinds != null
                || effects.UnobservedKinds != null || effects.CountsReliable != null || effects.Attribution != null;
            return observed ? null : effects;
        }

        /// <summary>
        /// 没有**已观测到的**增删改。刻意不把「未观测」算作非空:它只回答已观测部分,
        /// 调用方要同时看 <see cref="UnobservedKinds"/>(operation lane 的快照差恒无此字段,语义不变)。
        /// </summary>
        public bool IsEmpty => CreatedCount == 0 && DeletedCount == 0 && (ModifiedCount ?? 0) == 0;

        /// <summary>由前后 id 集合构造。id 按序数排序,保证同一变更每次产出同一份报告。</summary>
        public static EffectSet FromSnapshots(IReadOnlyCollection<Guid> before, IReadOnlyCollection<Guid> after)
        {
            if (before == null) throw new ArgumentNullException(nameof(before));
            if (after == null) throw new ArgumentNullException(nameof(after));

            var beforeSet = new HashSet<Guid>(before);
            var afterSet = new HashSet<Guid>(after);

            var created = new List<Guid>();
            foreach (Guid id in afterSet)
            {
                if (!beforeSet.Contains(id)) created.Add(id);
            }
            var deleted = new List<Guid>();
            foreach (Guid id in beforeSet)
            {
                if (!afterSet.Contains(id)) deleted.Add(id);
            }
            created.Sort();
            deleted.Sort();

            var effects = new EffectSet
            {
                CreatedCount = created.Count,
                DeletedCount = deleted.Count,
                CreatedIdsTruncated = created.Count > IdListCap,
                DeletedIdsTruncated = deleted.Count > IdListCap,
            };
            effects.CreatedIds = effects.CreatedIdsTruncated ? Array.Empty<Guid>() : created.ToArray();
            effects.DeletedIds = effects.DeletedIdsTruncated ? Array.Empty<Guid>() : deleted.ToArray();
            return effects;
        }
    }
}
