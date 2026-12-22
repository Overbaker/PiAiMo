// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Linq;
using AiMo.Common.Execution;
using AiMo.Common.Transport;
using CsCheck;
using Newtonsoft.Json.Linq;
using Xunit;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// 代码执行副作用观测(aimo-continuation-integrity 4.2/4.5):净效果记账、有界 id 列表、
    /// 未观测类别永不报 0,以及线上形状对 operation lane 逐字节不变。
    /// </summary>
    public sealed class EffectObservationTests
    {
        static EffectObservation FullyObserved()
        {
            var observation = new EffectObservation();
            foreach (string kind in ObservedEffectKinds.Objects) observation.Observing(kind);
            return observation;
        }

        [Fact]
        public void NothingHappened_AllZero_FullObjectObservation()
        {
            EffectSet effects = FullyObserved().Stop(rolledBack: false, undoRecordComplete: true);

            Assert.Equal(0, effects.CreatedCount);
            Assert.Equal(0, effects.DeletedCount);
            Assert.Equal(0, effects.ModifiedCount);
            Assert.Empty(effects.CreatedIds);
            Assert.Empty(effects.DeletedIds);
            Assert.Empty(effects.ModifiedIds!);
            Assert.True(effects.IsEmpty);
            Assert.Equal(ObservedEffectKinds.Objects, effects.ObservedKinds);
            // 图层 / 视图没有订阅:如实列为未观测,而不是报「没变」。
            Assert.Equal(new[] { ObservedEffectKinds.Layers, ObservedEffectKinds.Views }, effects.UnobservedKinds);
            Assert.False(effects.RolledBack);
            Assert.True(effects.UndoRecordComplete);
            Assert.True(effects.CountsReliable);
            Assert.Equal(EffectAttributions.DocumentWindow, effects.Attribution);
        }

        [Fact]
        public void TwoAddsThenThrow_WithoutRollback_ReportsTwoCreated()
        {
            var observation = FullyObserved();
            Guid a = Guid.NewGuid(), b = Guid.NewGuid();
            observation.Added(a);
            observation.Added(b);

            EffectSet effects = observation.Stop(rolledBack: false, undoRecordComplete: false);

            Assert.Equal(2, effects.CreatedCount);
            Assert.Equal(new[] { a, b }.OrderBy(x => x).ToArray(), effects.CreatedIds);
            Assert.False(effects.RolledBack);
            Assert.False(effects.IsEmpty);
        }

        [Fact]
        public void RollbackDeletesTheCreatedObjects_NetZero_RolledBackTrue()
        {
            var observation = FullyObserved();
            Guid a = Guid.NewGuid(), b = Guid.NewGuid();
            observation.Added(a);
            observation.Added(b);
            // RunUndoScope.Rollback → Rhino 撤销新增 = 对同一 id 发 Delete。
            observation.Deleted(a);
            observation.Deleted(b);

            EffectSet effects = observation.Stop(rolledBack: true, undoRecordComplete: true);

            Assert.Equal(0, effects.CreatedCount);
            Assert.Equal(0, effects.DeletedCount);
            Assert.True(effects.RolledBack);
        }

        [Fact]
        public void ReplaceSequence_IsOneModification_NotACreateAndDelete()
        {
            var observation = FullyObserved();
            Guid id = Guid.NewGuid();
            // 非撤销期间:Replace → Delete → Add(同一 id)。
            observation.Replaced(id);
            observation.Deleted(id);
            observation.Added(id);

            EffectSet effects = observation.Stop(false, true);

            Assert.Equal(0, effects.CreatedCount);
            Assert.Equal(0, effects.DeletedCount);
            Assert.Equal(1, effects.ModifiedCount);
            Assert.Equal(new[] { id }, effects.ModifiedIds);
        }

        [Fact]
        public void ReplaceDuringUndo_DeleteThenUndelete_StaysAModification()
        {
            var observation = FullyObserved();
            Guid id = Guid.NewGuid();
            observation.Replaced(id);
            observation.Deleted(id);
            observation.Undeleted(id);

            EffectSet effects = observation.Stop(true, true);

            Assert.Equal(0, effects.DeletedCount);
            Assert.Equal(1, effects.ModifiedCount);
        }

        [Fact]
        public void UndoOfADeletion_RestoresWithoutCountingAModification()
        {
            var observation = FullyObserved();
            Guid id = Guid.NewGuid();
            observation.Deleted(id);
            observation.Undeleted(id);

            EffectSet effects = observation.Stop(true, true);

            Assert.True(effects.IsEmpty);
        }

        [Fact]
        public void ModifiedOnlyReportsPreexistingSurvivors()
        {
            var observation = FullyObserved();
            Guid created = Guid.NewGuid(), removed = Guid.NewGuid(), edited = Guid.NewGuid();
            observation.Added(created);
            observation.AttributesModified(created); // 新建对象的属性修改属于 created
            observation.AttributesModified(removed);
            observation.Deleted(removed);            // 改过又删掉的属于 deleted
            observation.AttributesModified(edited);
            observation.AttributesModified(edited);  // 同一对象多次修改只计一次

            EffectSet effects = observation.Stop(false, true);

            Assert.Equal(1, effects.CreatedCount);
            Assert.Equal(1, effects.DeletedCount);
            Assert.Equal(1, effects.ModifiedCount);
            Assert.Equal(new[] { edited }, effects.ModifiedIds);
        }

        [Fact]
        public void IdListsAreBoundedButCountsStayExact()
        {
            var observation = FullyObserved();
            Guid[] ids = Enumerable.Range(0, EffectObservation.IdListCap + 37).Select(_ => Guid.NewGuid()).ToArray();
            foreach (Guid id in ids) observation.Added(id);

            EffectSet effects = observation.Stop(false, true);

            Assert.Equal(ids.Length, effects.CreatedCount);
            Assert.True(effects.CreatedIdsTruncated);
            Assert.Equal(EffectObservation.IdListCap, effects.CreatedIds.Length);
            Assert.Equal(ids.OrderBy(x => x).Take(EffectObservation.IdListCap).ToArray(), effects.CreatedIds);
            Assert.False(effects.DeletedIdsTruncated);
            Assert.False(effects.ModifiedIdsTruncated);
        }

        [Fact]
        public void ObservationFailure_ListsTheKindUnobserved_NeverAsObserved()
        {
            var observation = FullyObserved();
            observation.Unobserved(ObservedEffectKinds.ObjectDelete);   // 订阅失败
            observation.Failed(ObservedEffectKinds.ObjectAttributes);   // 处理器失败
            observation.Observing(ObservedEffectKinds.ObjectAttributes); // 失败后不得回到已观测

            EffectSet effects = observation.Stop(false, true);

            Assert.DoesNotContain(ObservedEffectKinds.ObjectDelete, effects.ObservedKinds!);
            Assert.DoesNotContain(ObservedEffectKinds.ObjectAttributes, effects.ObservedKinds!);
            Assert.Contains(ObservedEffectKinds.ObjectDelete, effects.UnobservedKinds!);
            Assert.Contains(ObservedEffectKinds.ObjectAttributes, effects.UnobservedKinds!);
            Assert.Equal(new[] { ObservedEffectKinds.ObjectAdd, ObservedEffectKinds.ObjectReplace }, effects.ObservedKinds);
            Assert.False(effects.CountsReliable);
        }

        [Fact]
        public void Counterexample_AddSeenRollbackDeleteMissed_CountsAreUnreliableNotALowerBound()
        {
            // 真实净值 0(新增后被回滚删除),但 Delete 没订阅上:只看到 Add 会报 created 1 —— 既非事实也非下界。
            var observation = FullyObserved();
            observation.Unobserved(ObservedEffectKinds.ObjectDelete);
            Guid id = Guid.NewGuid();
            observation.Added(id);
            // (回滚发出的 Deleted(id) 未被观测)

            EffectSet effects = observation.Stop(rolledBack: true, undoRecordComplete: true);

            Assert.Equal(1, effects.CreatedCount);
            Assert.False(effects.CountsReliable);
            Assert.True(effects.RolledBack);
        }

        [Fact]
        public void Counterexample_AddMissedDeleteSeen_CountsAreUnreliable()
        {
            // 窗口内新建又删除(真实净值 0),但 Add 未观测:只看到 Delete 会报 deleted 1。
            var observation = FullyObserved();
            observation.Failed(ObservedEffectKinds.ObjectAdd);
            observation.Deleted(Guid.NewGuid());

            EffectSet effects = observation.Stop(rolledBack: true, undoRecordComplete: true);

            Assert.Equal(1, effects.DeletedCount);
            Assert.False(effects.CountsReliable);
        }

        [Fact]
        public void ChangesAfterTheUndoRecordSettled_AreNotCoveredByIt()
        {
            var before = FullyObserved();
            before.Added(Guid.NewGuid());
            before.UndoSettled();
            Assert.True(before.Stop(false, undoRecordComplete: true).UndoRecordComplete);

            var after = FullyObserved();
            after.UndoSettled();
            after.AttributesModified(Guid.NewGuid()); // 例如清理阶段改了文档
            EffectSet effects = after.Stop(false, undoRecordComplete: true);
            Assert.False(effects.UndoRecordComplete);
            Assert.Equal(1, effects.ModifiedCount);
        }

        // —— 新宿主 + 旧 Router(aimo-continuation-integrity review 4)——

        /// <summary>旧 Router 的 EffectSet 形状(ControlJson 拒绝未映射字段)。</summary>
        sealed class LegacyEffectSet
        {
            public Guid[] CreatedIds { get; set; } = Array.Empty<Guid>();
            public int CreatedCount { get; set; }
            public bool CreatedIdsTruncated { get; set; }
            public Guid[] DeletedIds { get; set; } = Array.Empty<Guid>();
            public int DeletedCount { get; set; }
            public bool DeletedIdsTruncated { get; set; }
            public bool IsEmpty { get; set; }
        }

        [Fact]
        public void OldRouterShape_RejectsObservedEffects_ButForPeerKeepsTheReportReadable()
        {
            var observation = FullyObserved();
            observation.Added(Guid.NewGuid());
            EffectSet observed = observation.Stop(false, true);

            Assert.ThrowsAny<Newtonsoft.Json.JsonException>(() => ControlJson.Deserialize<LegacyEffectSet>(ControlJson.Serialize(observed)));

            // 未协商:观测报告整份不发(null = 未知),而不是剥字段冒充快照差。
            Assert.Null(EffectSet.ForPeer(observed, peerAcceptsObservedEffects: false));
            Assert.Same(observed, EffectSet.ForPeer(observed, peerAcceptsObservedEffects: true));

            // 快照差(operation lane)不受影响,旧形状照读。
            EffectSet snapshot = EffectSet.FromSnapshots(Array.Empty<Guid>(), new[] { Guid.NewGuid() });
            Assert.Same(snapshot, EffectSet.ForPeer(snapshot, peerAcceptsObservedEffects: false));
            LegacyEffectSet legacy = ControlJson.Deserialize<LegacyEffectSet>(ControlJson.Serialize(snapshot))!;
            Assert.Equal(1, legacy.CreatedCount);
        }

        [Fact]
        public void HandshakeDeclaresObservedEffects_WithoutAddingFrameMembers()
        {
            string frame = ExecutionPipeProtocol.Handshake();
            Assert.True(ExecutionPipeProtocol.TryParse(frame, out ExecutionPipeMessage parsed));
            Assert.True(ExecutionPipeProtocol.OffersFeature(parsed, ExecutionPipeProtocol.ObservedEffectsFeature));

            // 旧客户端的握手:Text 为空 ⇒ 未声明。
            string old = ExecutionPipeProtocol.Serialize(new ExecutionPipeMessage { V = ExecutionPipeProtocol.Version, Kind = ExecutionPipeMessageKind.Handshake });
            Assert.True(ExecutionPipeProtocol.TryParse(old, out ExecutionPipeMessage oldParsed));
            Assert.False(ExecutionPipeProtocol.OffersFeature(oldParsed, ExecutionPipeProtocol.ObservedEffectsFeature));

            // 帧成员集合不变:旧宿主(拒未映射字段)照样能解析新客户端的握手。
            Assert.Equal(JObject.Parse(old).Properties().Select(p => p.Name).OrderBy(n => n), JObject.Parse(frame).Properties().Select(p => p.Name).OrderBy(n => n));
            Assert.Equal(ExecutionPipeProtocol.ObservedEffectsFeature, RouterStatusFeature());
        }

        static string RouterStatusFeature() => AiMo.Common.Router.RouterStatus.ObservedEffectsFeature;

        [Fact]
        public void KindsNeverDeclared_AreReportedUnobserved()
        {
            // 适配器一个类别都没订阅上:没有任何类别可以被当作「观测到 0」。
            EffectSet effects = new EffectObservation().Stop(false, false);
            Assert.False(effects.CountsReliable);

            Assert.Empty(effects.ObservedKinds!);
            foreach (string kind in ObservedEffectKinds.Objects) Assert.Contains(kind, effects.UnobservedKinds!);
        }

        [Fact]
        public void EventsAfterStopAreIgnored()
        {
            var observation = FullyObserved();
            EffectSet effects = observation.Stop(false, true);
            observation.Added(Guid.NewGuid());
            observation.Unobserved(ObservedEffectKinds.ObjectAdd);

            Assert.True(observation.IsStopped);
            Assert.Equal(0, effects.CreatedCount);
            Assert.Equal(0, observation.Stop(false, true).CreatedCount);
            Assert.Contains(ObservedEffectKinds.ObjectAdd, observation.Stop(false, true).ObservedKinds!);
        }

        /// <summary>任意事件序列:各集合两两不交,计数与 id 列表一致且有界。</summary>
        [Fact]
        public void NetAccountingInvariantsHoldForAnyEventSequence()
        {
            Gen<(int kind, int id)[]> events = Gen.Select(Gen.Int[0, 4], Gen.Int[0, 7]).Array[0, 64];
            events.Sample(sequence =>
            {
                Guid[] pool = Enumerable.Range(1, 8).Select(i => new Guid(i, 0, 0, new byte[8])).ToArray();
                var observation = FullyObserved();
                foreach ((int kind, int id) in sequence)
                {
                    Guid g = pool[id];
                    switch (kind)
                    {
                        case 0: observation.Added(g); break;
                        case 1: observation.Deleted(g); break;
                        case 2: observation.Replaced(g); break;
                        case 3: observation.AttributesModified(g); break;
                        default: observation.Undeleted(g); break;
                    }
                }
                EffectSet effects = observation.Stop(false, true);
                Assert.Equal(effects.CreatedCount, effects.CreatedIds.Length);
                Assert.Equal(effects.DeletedCount, effects.DeletedIds.Length);
                Assert.Equal(effects.ModifiedCount, effects.ModifiedIds!.Length);
                Assert.Empty(effects.CreatedIds.Intersect(effects.DeletedIds));
                Assert.Empty(effects.CreatedIds.Intersect(effects.ModifiedIds));
                Assert.Empty(effects.DeletedIds.Intersect(effects.ModifiedIds));
            }, iter: 500);
        }

        [Fact]
        public void SnapshotEffects_KeepTheirOldWireShape()
        {
            // operation lane 的快照差不带任何观测字段:旧 Router(拒未映射字段)照常能读。
            EffectSet snapshot = EffectSet.FromSnapshots(new[] { Guid.NewGuid() }, new[] { Guid.NewGuid() });
            JObject wire = JObject.Parse(ControlJson.Serialize(snapshot));

            foreach (string name in new[] { "ModifiedCount", "ModifiedIds", "ModifiedIdsTruncated", "RolledBack", "UndoRecordComplete", "ObservedKinds", "UnobservedKinds" })
            {
                Assert.False(wire.ContainsKey(name), name + " must be omitted when not observed");
            }
        }

        [Fact]
        public void ObservedEffects_RoundTripThroughControlJson()
        {
            var observation = FullyObserved();
            observation.Unobserved(ObservedEffectKinds.ObjectReplace);
            Guid id = Guid.NewGuid();
            observation.Added(id);
            var report = ExecutionReport.Fault(Guid.NewGuid(), ExecutionStatus.Failed, SkillErrorCodes.RuntimeFailed, "boom");
            report.Effects = observation.Stop(rolledBack: false, undoRecordComplete: true);

            ExecutionReport back = ControlJson.Deserialize<ExecutionReport>(ControlJson.Serialize(report))!;

            Assert.Equal(1, back.Effects!.CreatedCount);
            Assert.Equal(new[] { id }, back.Effects.CreatedIds);
            Assert.Equal(0, back.Effects.ModifiedCount);
            Assert.False(back.Effects.RolledBack);
            Assert.True(back.Effects.UndoRecordComplete);
            Assert.Equal(report.Effects.ObservedKinds, back.Effects.ObservedKinds);
            Assert.Equal(report.Effects.UnobservedKinds, back.Effects.UnobservedKinds);
        }
    }
}
