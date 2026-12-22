// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using AiMo.Common.Targeting;
using CsCheck;
using Xunit;
using AiMo.Rhino.Pipeline;

namespace AiMo.Concurrency.Tests
{
    /// <summary>
    /// 运行时会话身份的不变量(task 8.1g)。要点不是「能生成 id」,而是**它绝不会把一个 id 解析到别的文档上**:
    /// 同序号恒得同 id、不同序号必得不同 id、没登记过的 id 一律查不到(含另一个进程留下的 id)。
    /// </summary>
    public class RhinoDocumentIdentityMapTests
    {
        [Fact]
        public void NoDocument_HasNoIdentity()
        {
            // 序号 0 = 没有活动文档。必须给 Guid.Empty,让 CreateSession 在建会话前就拒绝(task 8.1h)。
            var map = new RhinoDocumentIdentityMap();
            Assert.Equal(Guid.Empty, map.IdFor(0));
            Assert.False(map.TryGetRuntimeSerialNumber(Guid.Empty, out _));
        }

        [Fact]
        public void IdFor_IsIdempotent_PerSerialNumber()
        {
            Gen.UInt[1, uint.MaxValue].Array[1, 8].Sample(serialNumbers =>
            {
                var map = new RhinoDocumentIdentityMap();
                var first = serialNumbers.Select(map.IdFor).ToArray();
                var second = serialNumbers.Select(map.IdFor).ToArray();
                return first.SequenceEqual(second);
            }, iter: 200);
        }

        [Fact]
        public void DistinctSerialNumbers_NeverShareAnIdentity()
        {
            // 共用 id 就意味着两个文档指向同一个目标 —— 正是「另存为复制文档用户文本」曾造成的歧义。
            Gen.UInt[1, uint.MaxValue].Array[1, 8].Sample(serialNumbers =>
            {
                var map = new RhinoDocumentIdentityMap();
                var distinctSerials = new HashSet<uint>(serialNumbers);
                var ids = new HashSet<Guid>(distinctSerials.Select(map.IdFor));
                return ids.Count == distinctSerials.Count && !ids.Contains(Guid.Empty);
            }, iter: 200);
        }

        [Fact]
        public void Identity_RoundTripsToItsOwnSerialNumber()
        {
            Gen.UInt[1, uint.MaxValue].Array[1, 8].Sample(serialNumbers =>
            {
                var map = new RhinoDocumentIdentityMap();
                foreach (uint serialNumber in serialNumbers)
                {
                    Guid id = map.IdFor(serialNumber);
                    if (!map.TryGetRuntimeSerialNumber(id, out uint resolved) || resolved != serialNumber)
                    {
                        return false;
                    }
                }
                return true;
            }, iter: 200);
        }

        [Fact]
        public void UnknownIdentity_ResolvesToNothing()
        {
            // 查不到必须是"查不到",不能顺手给一个文档 —— 调用方据此返回 TargetChanged 而非改错文档。
            (
                from registered in Gen.UInt[1, uint.MaxValue].Array[0, 4]
                from stranger in Gen.Guid
                select (registered, stranger)
            ).Sample(input =>
            {
                var map = new RhinoDocumentIdentityMap();
                var minted = new HashSet<Guid>(input.registered.Select(map.IdFor));
                bool found = map.TryGetRuntimeSerialNumber(input.stranger, out _);
                return found == minted.Contains(input.stranger);
            }, iter: 300);
        }

        [Fact]
        public void IdentitiesFromAnotherProcess_NeverResolve()
        {
            // 两个 map = 两次 Rhino 进程。重启后运行期序号会从头再来,若 id 由序号推导,
            // 上个进程持久化的 id 就会静默命中新进程里"序号恰好相同"的另一个文档。随机铸造杜绝这条路。
            var previousProcess = new RhinoDocumentIdentityMap();
            var currentProcess = new RhinoDocumentIdentityMap();

            for (uint serialNumber = 1; serialNumber <= 16; serialNumber++)
            {
                Guid stale = previousProcess.IdFor(serialNumber);
                currentProcess.IdFor(serialNumber);
                Assert.False(currentProcess.TryGetRuntimeSerialNumber(stale, out _));
            }
        }

        [Fact]
        public void SharedMap_IsOneInstanceForTheWholeProcess()
        {
            // 捕获点与执行点各自 new 一个 RhinoDocumentSource,都取 Shared。若 Shared 退化成
            // `=> new RhinoDocumentIdentityMap()`(表达式体属性,改一个字符的事),捕获到的 id
            // 在执行侧就查不到 —— 这里立刻红,而不是等到真机上每个 run 都 TargetChanged。
            Assert.Same(RhinoDocumentIdentityMap.Shared, RhinoDocumentIdentityMap.Shared);

            // Shared 是进程全局的:用一个本用例独有的序号,免得和别的用例互相污染。
            const uint captureSiteSerialNumber = 810_425;
            Guid captured = RhinoDocumentIdentityMap.Shared.IdFor(captureSiteSerialNumber);

            Assert.True(RhinoDocumentIdentityMap.Shared.TryGetRuntimeSerialNumber(captured, out uint resolved));
            Assert.Equal(captureSiteSerialNumber, resolved);
        }

        [Fact]
        public async Task ConcurrentCapture_MintsExactlyOneIdentityPerDocument()
        {
            var map = new RhinoDocumentIdentityMap();
            const uint serialNumber = 42;

            Guid[] ids = await Task.WhenAll(
                Enumerable.Range(0, 64).Select(_ => Task.Run(() => map.IdFor(serialNumber))));

            Assert.Single(new HashSet<Guid>(ids));
            Assert.True(map.TryGetRuntimeSerialNumber(ids[0], out uint resolved));
            Assert.Equal(serialNumber, resolved);
        }
    }
}
