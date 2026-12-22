// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using CsCheck;
using Xunit;
using AiMo.Common.Execution;
using AiMo.Rhino.Pipeline;

namespace AiMo.Concurrency.Tests
{
    public class RunUndoScopeTests
    {
        sealed class FakeRecorder : IRhinoUndoRecorder
        {
            readonly uint _serial;
            readonly bool _undoResult;
            public FakeRecorder(uint serial, bool undoResult = true) { _serial = serial; _undoResult = undoResult; }
            public int BeginCount;
            public int EndCount;
            public int UndoCount;
            public uint LastEndSerial;
            public uint BeginRecord(string label) { BeginCount++; return _serial; }
            public void EndRecord(uint serial) { EndCount++; LastEndSerial = serial; }
            public bool Undo() { UndoCount++; return _undoResult; }
        }

        [Fact]
        public void Begin_Dispose_ClosesRecord_CompleteTrue()
        {
            var rec = new FakeRecorder(serial: 42);
            Guid runId = Guid.NewGuid();
            var scope = RunUndoScope.Begin(rec, runId, "label");
            Assert.True(scope.IsOpen);
            scope.Dispose();
            Assert.False(scope.IsOpen);
            Assert.Equal(1, rec.BeginCount);
            Assert.Equal(1, rec.EndCount);
            Assert.Equal(42u, rec.LastEndSerial);
            UndoInfo info = scope.ToUndoInfo();
            Assert.True(info.Complete);
            Assert.Equal(runId, info.RunId);
            Assert.Equal("label", info.Label);
        }

        [Fact]
        public void BeginFailed_SerialZero_CompleteFalse_NoEnd()
        {
            var rec = new FakeRecorder(serial: 0); // 开记录失败
            var scope = RunUndoScope.Begin(rec, Guid.NewGuid(), "x");
            Assert.False(scope.IsOpen);
            scope.Dispose();
            Assert.Equal(0, rec.EndCount); // serial=0 不关
            Assert.False(scope.ToUndoInfo().Complete);
        }

        [Fact]
        public void Rollback_ClosesThenUndoes()
        {
            var rec = new FakeRecorder(serial: 7, undoResult: true);
            var scope = RunUndoScope.Begin(rec, Guid.NewGuid(), "r");
            bool rolled = scope.Rollback();
            Assert.True(rolled);
            Assert.Equal(1, rec.EndCount);  // 先关
            Assert.Equal(1, rec.UndoCount); // 再撤销
            Assert.True(scope.ToUndoInfo().Complete); // checkpoint 曾存在且已关
        }

        [Fact]
        public void Rollback_SerialZero_NoUndo_ReturnsFalse()
        {
            var rec = new FakeRecorder(serial: 0);
            var scope = RunUndoScope.Begin(rec, Guid.NewGuid(), "r");
            Assert.False(scope.Rollback());
            Assert.Equal(0, rec.UndoCount);
        }

        [Fact]
        public void DoubleDispose_EndsOnce()
        {
            var rec = new FakeRecorder(serial: 5);
            var scope = RunUndoScope.Begin(rec, Guid.NewGuid(), "d");
            scope.Dispose();
            scope.Dispose();
            Assert.Equal(1, rec.EndCount);
        }

        [Fact]
        public void RollbackThenDispose_UndoOnce_EndOnce()
        {
            var rec = new FakeRecorder(serial: 9);
            var scope = RunUndoScope.Begin(rec, Guid.NewGuid(), "rd");
            scope.Rollback();
            scope.Dispose();
            Assert.Equal(1, rec.EndCount);
            Assert.Equal(1, rec.UndoCount);
        }

        [Fact]
        public void NullRecorder_Throws()
        {
            Assert.Throws<ArgumentNullException>(() => RunUndoScope.Begin(null, Guid.NewGuid(), "x"));
        }

        // PBT:Complete ⇔ (serial≠0 ∧ 已关);EndRecord 幂等恰一次(serial≠0);Undo 仅 rollback 且 serial≠0 时一次
        [Fact]
        public void Pbt_CheckpointBookkeeping()
        {
            Gen<(uint serial, bool rollback, bool undoResult, bool doubleClose)> cases =
                from serialInt in Gen.Int[0, 100]
                from rollback in Gen.Bool
                from undoResult in Gen.Bool
                from doubleClose in Gen.Bool
                select ((uint)serialInt, rollback, undoResult, doubleClose);

            cases.Sample(t =>
            {
                var rec = new FakeRecorder(t.serial, t.undoResult);
                var scope = RunUndoScope.Begin(rec, Guid.NewGuid(), "p");
                Assert.Equal(1, rec.BeginCount);

                if (t.rollback)
                {
                    bool rolled = scope.Rollback();
                    Assert.Equal(t.serial != 0 && t.undoResult, rolled);
                }
                if (t.doubleClose)
                {
                    scope.Dispose();
                }
                scope.Dispose(); // 总会关一次

                Assert.Equal(t.serial != 0 ? 1 : 0, rec.EndCount);                 // serial≠0 恰关一次,幂等
                Assert.Equal(t.rollback && t.serial != 0 ? 1 : 0, rec.UndoCount);  // 仅 rollback 且可开记录才撤销
                Assert.Equal(t.serial != 0, scope.ToUndoInfo().Complete);          // Complete ⇔ serial≠0 且已关
                Assert.False(scope.IsOpen);
            }, iter: 1000);
        }
    }
}
