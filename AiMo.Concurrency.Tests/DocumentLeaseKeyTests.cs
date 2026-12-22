// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;
using AiMo.Common.Targeting;
using AiMo.Common.Execution;
using CsCheck;
using Xunit;

namespace AiMo.Concurrency.Tests
{
    /// <summary>
    /// lease 键降为文档级之后的不变量(task 7.3,PBT **P5 目标与 lease**)。
    ///
    /// 关键在**同一块画布上的两次 run 必须互相排斥**,不论它们挂在哪个组件上。
    /// 先前按 (Document, Instance) 加锁时,两个组件上的 run 会同时改同一块画布,
    /// 而 lease 让双方都以为自己独占 —— 那种冲突不会报错,只会产出错的图。
    /// </summary>
    public class DocumentLeaseKeyTests
    {
        static readonly TargetScope[] DocumentScopes =
            { TargetScope.GhDocument, TargetScope.GhComponent, TargetScope.RhinoDocument };

        [Fact]
        public void SameDocument_AlwaysCollides_WhateverTheScope() =>
            Gen.Select(Gen.Guid, Gen.OneOfConst(DocumentScopes), Gen.OneOfConst(DocumentScopes))
                .Sample(input =>
                {
                    (Guid documentId, TargetScope a, TargetScope b) = input;
                    return TargetKey.ForRun(a, documentId).Equals(TargetKey.ForRun(b, documentId));
                }, iter: 300);

        [Fact]
        public void DifferentDocuments_NeverCollide() =>
            Gen.Select(Gen.Guid, Gen.Guid, Gen.OneOfConst(DocumentScopes))
                .Sample(input =>
                {
                    (Guid first, Guid second, TargetScope scope) = input;
                    if (first == second) return true;
                    return !TargetKey.ForRun(scope, first).Equals(TargetKey.ForRun(scope, second));
                }, iter: 300);

        /// <summary>
        /// 宿主级 run 忽略文档:<c>gh_create_document</c> 还没有画布可言,
        /// 所有宿主级 run 共用一把锁彼此排队,而不是各自拿一把形同虚设的锁。
        /// </summary>
        [Fact]
        public void HostScope_IgnoresTheDocument_AndSharesOneKey() =>
            Gen.Select(Gen.Guid, Gen.Guid).Sample(pair =>
                TargetKey.ForRun(TargetScope.Host, pair.Item1)
                    .Equals(TargetKey.ForRun(TargetScope.Host, pair.Item2)),
                iter: 200);

        /// <summary>宿主级不得与任何文档级撞键 —— 建新画布不该被一次画布操作挡住。</summary>
        [Fact]
        public void HostScope_DoesNotCollideWithARealDocument() =>
            Gen.Guid.Where(x => x != Guid.Empty).Sample(documentId =>
                !TargetKey.ForRun(TargetScope.Host, documentId)
                    .Equals(TargetKey.ForRun(TargetScope.GhDocument, documentId)),
                iter: 200);

        /// <summary>键里不再带组件实例 —— 否则「文档级」只是名字上的。</summary>
        [Fact]
        public void TheKeyCarriesNoComponentInstance() =>
            Gen.Select(Gen.Guid, Gen.OneOfConst(Enum.GetValues<TargetScope>()))
                .Sample(pair => TargetKey.ForRun(pair.Item2, pair.Item1).InstanceId == Guid.Empty, iter: 200);

        /// <summary>
        /// 端到端的排他性:同一文档上并发取 lease,任意时刻至多一个持有者。
        /// 上面几条只证明键相等,这条证明**相等的键真的会排队**。
        /// </summary>
        [Fact]
        public void ConcurrentRunsOnOneDocument_SerializeThroughTheRegistry()
        {
            var registry = new TargetLeaseRegistry();
            var documentId = Guid.NewGuid();
            DateTimeOffset deadline = DateTimeOffset.UtcNow.AddMinutes(5);

            var holders = new List<Guid>();
            var granted = new List<Guid>();
            RunTerminationFence ownerFence = null;
            foreach (TargetScope scope in DocumentScopes)
            {
                var runId = Guid.NewGuid();
                var fence = new RunTerminationFence();
                if (registry.TryAcquire(TargetKey.ForRun(scope, documentId), runId, deadline, fence, out _))
                {
                    granted.Add(runId);
                    ownerFence = fence;
                }
                holders.Add(runId);
            }

            Assert.Single(granted);
            ownerFence.CompleteProducer();
            registry.Release(TargetKey.ForRun(TargetScope.GhDocument, documentId), granted[0]);
            Assert.True(registry.TryAcquire(
                TargetKey.ForRun(TargetScope.GhComponent, documentId), holders[1], deadline,
                new RunTerminationFence(), out _));
        }

        [Fact]
        public void ArbitraryComponentIdentityCannotSplitADocumentLease() =>
            Gen.Select(Gen.Guid.Where(id => id != Guid.Empty), Gen.Guid, Gen.Guid,
                Gen.OneOfConst(DocumentScopes)).Sample(input =>
            {
                (Guid document, Guid firstInstance, Guid secondInstance, TargetScope scope) = input;
                var firstIdentity = new TargetKey(document, firstInstance);
                var secondIdentity = new TargetKey(document, secondInstance);
                TargetKey firstLease = TargetKey.ForRun(scope, firstIdentity.DocumentId);
                TargetKey secondLease = TargetKey.ForRun(scope, secondIdentity.DocumentId);
                Assert.Equal(firstLease, secondLease);
                Assert.Equal(Guid.Empty, firstLease.InstanceId);
                Assert.NotEqual(TargetKey.ForRun(TargetScope.Host, document), firstLease);
            }, iter: 400);
    }
}
