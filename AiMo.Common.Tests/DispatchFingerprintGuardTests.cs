// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using AiMo.Common.Execution;
using AiMo.Common.Operations;
using AiMo.Common.Targeting;
using Xunit;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// 目录哈希必须覆盖**每一个影响分派与执行的字段**。
    ///
    /// 🔴 **由一个版本门槛的洞催生**（2026-08-31 实测）：`CatalogHash` 此前算的是
    /// <c>Key + ":" + SchemaHash</c>，`Key = Name@Version`、`SchemaHash` 只含参数与结果 schema。
    /// 于是一条算子从 <c>ReadOnly</c> 变 <c>Mutating</c>、或换一个 <c>Scope</c>，
    /// **目录哈希纹丝不动**。Boss 定案用 `CatalogHash` 做 harness↔宿主的版本门槛，
    /// 而这个洞让门槛恰恰对「破坏性变更」失明 —— 门槛能挡住的只剩下 schema 改动。
    ///
    /// 这里逐字段构造「只差一个维度」的两份目录，断言哈希必须不同。清单只可**变长**：
    /// 将来 `OperationDescriptor` 再加影响分派的字段，这里要跟着加一条。
    /// </summary>
    public class DispatchFingerprintGuardTests
    {
        sealed class Ctx { }
        sealed class NoParams { }
        sealed class Result { public bool Ok { get; set; } }
        sealed class OtherResult { public int Count { get; set; } }

        static string HashOf(
            string name = "probe",
            string version = "1.0.0",
            TargetScopeSelector? scope = null,
            OperationMutability mutability = OperationMutability.ReadOnly,
            bool alternateResult = false)
        {
            var catalog = new OperationCatalog<Ctx>();
            if (alternateResult)
            {
                catalog.Register<NoParams, OtherResult>(
                    name, version, scope ?? TargetScopeSelector.RhinoDocument, mutability,
                    (_, __) => new OtherResult());
            }
            else
            {
                catalog.Register<NoParams, Result>(
                    name, version, scope ?? TargetScopeSelector.RhinoDocument, mutability,
                    (_, __) => new Result());
            }
            return catalog.Describe().CatalogHash;
        }

        [Fact]
        public void MutabilityAloneChangesTheCatalogHash()
        {
            Assert.NotEqual(
                HashOf(mutability: OperationMutability.ReadOnly),
                HashOf(mutability: OperationMutability.Mutating));
        }

        [Fact]
        public void ScopeAloneChangesTheCatalogHash()
        {
            Assert.NotEqual(
                HashOf(scope: TargetScopeSelector.RhinoDocument),
                HashOf(scope: TargetScopeSelector.Host));
        }

        [Fact]
        public void NameVersionAndSchemaStillChangeTheCatalogHash()
        {
            string baseline = HashOf();
            Assert.NotEqual(baseline, HashOf(name: "probe2"));
            Assert.NotEqual(baseline, HashOf(version: "2.0.0"));
            Assert.NotEqual(baseline, HashOf(alternateResult: true));
        }

        /// <summary>
        /// 同样的目录算两次必须得到同一个哈希 —— 否则它做不了门槛。
        /// （`Describe()` 内部按 Scope/Name/Version 排序，正是为此。）
        /// </summary>
        [Fact]
        public void TheSameCatalogHashesIdentically()
        {
            Assert.Equal(HashOf(), HashOf());
        }
    }
}
