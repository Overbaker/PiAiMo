// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;

namespace AiMo.Common.Targeting
{
    /// <summary>
    /// 运行时会话身份(task 8.1g):把 Rhino 文档的运行期序号映射到一个进程内铸造的稳定 Guid。
    /// **只活在进程内存里,绝不写进文档** —— 先前用文档用户文本盖章会把文档标记为已修改、随保存持久化、
    /// 经「另存为」复制出两个同 id 的文档,且文档用户文本在多数 Rhino 版本上不可靠撤销:
    /// 仅仅开一个 skill 会话就可能让用户碰上保存提示。跨 Rhino 会话的**持久绑定**是另一件事(块F),
    /// 需要显式的持久化策略,不能靠会话捕获顺手落盘。
    ///
    /// id 每进程随机铸造 ⇒ 上一个进程留下的 id 在新进程里必然解析不到,不会静默绑到「运行期序号恰好相同」
    /// 的另一个文档;运行期序号在一次 Rhino 会话内不复用 ⇒ 关掉再开的同名文档拿到新序号、旧 id 解析失败。
    /// 两条都是 fail-closed —— 宁可明确报 <c>TargetChanged</c>,也不改错用户文档。
    ///
    /// 纯逻辑、无 RhinoCommon 依赖,故住在共享契约里:**两个插件装进同一个 Rhino 进程,
    /// 加载的是同一份 AiMo.Common.dll,于是「一个进程一份身份映射」才真的成立**。
    /// 留在 AiMo.Rhino 里的话,GH 侧只能长出第二份 —— 两份映射铸出的 id 互不认识,
    /// 而它们描述的是同一批 Rhino 文档。
    /// </summary>
    public sealed class RhinoDocumentIdentityMap
    {
        readonly object syncRoot = new object();
        readonly Dictionary<uint, Guid> idBySerialNumber = new Dictionary<uint, Guid>();
        readonly Dictionary<Guid, uint> serialNumberById = new Dictionary<Guid, uint>();

        /// <summary>
        /// 进程内唯一实例。<c>RhinoDocumentSource</c> 在会话捕获处与执行处各自 new,两处若各持一份映射,
        /// 捕获到的 id 在执行侧必然查不到 —— 每个 skill run 都会以 TargetChanged 失败,而单测全绿。
        /// 共享点因此放在**纯核这一侧**,好让它能被真正测到(适配器带 RhinoCommon,进不了 net8 测试工程)。
        /// </summary>
        public static RhinoDocumentIdentityMap Shared { get; } = new RhinoDocumentIdentityMap();

        /// <summary>
        /// 取该运行期序号的会话 id;首次见到即铸一个新的。幂等:同一序号恒得同一 id。
        /// 序号 0 表示「没有文档」,返回 <see cref="Guid.Empty"/> —— 调用方据此拒绝建会话(task 8.1h)。
        /// </summary>
        public Guid IdFor(uint runtimeSerialNumber)
        {
            if (runtimeSerialNumber == 0)
            {
                return Guid.Empty;
            }

            lock (syncRoot)
            {
                if (idBySerialNumber.TryGetValue(runtimeSerialNumber, out Guid existing))
                {
                    return existing;
                }

                Guid minted = Guid.NewGuid();
                idBySerialNumber.Add(runtimeSerialNumber, minted);
                serialNumberById.Add(minted, runtimeSerialNumber);
                return minted;
            }
        }

        /// <summary>反查运行期序号;未登记(含 <see cref="Guid.Empty"/>)返回 false,调用方据此拒绝而非另找文档。</summary>
        public bool TryGetRuntimeSerialNumber(Guid documentId, out uint runtimeSerialNumber)
        {
            lock (syncRoot)
            {
                return serialNumberById.TryGetValue(documentId, out runtimeSerialNumber);
            }
        }
    }
}
