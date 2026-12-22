// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using AiMo.Common.Execution;

namespace AiMo.Rhino.Pipeline
{
    /// <summary>
    /// Rhino undo 记录器抽象(seam)。真机适配器包 <c>RhinoDoc.BeginUndoRecord/EndUndoRecord/Undo</c>;
    /// 测试注入假实现,使 <see cref="RunUndoScope"/> 的 checkpoint 记账逻辑无 RhinoCommon 依赖、可 source-link 单测。
    /// </summary>
    public interface IRhinoUndoRecorder
    {
        /// <summary>开始一条 undo 记录,返回序号(<c>0</c> = 开始失败,不可保证撤销)。</summary>
        uint BeginRecord(string label);

        /// <summary>关闭指定序号的 undo 记录。</summary>
        void EndRecord(uint serial);

        /// <summary>撤销最近一步(回滚该 run 的几何副作用),返回是否成功。</summary>
        bool Undo();
    }

    /// <summary>
    /// 每个 mutating run 的 undo 检查点(task 3.4)。<see cref="Begin"/> 开一条 undo 记录包裹该 run 的几何副作用,
    /// <see cref="Dispose"/> 关闭它(用户可一步 Ctrl+Z 撤销整 run);失败/取消/超时路径 <see cref="Rollback"/> 一步回滚。
    /// 开记录失败(serial=0,如文档不可开记录)则 <see cref="UndoInfo.Complete"/>=false(不可保证撤销)。
    /// 纯逻辑 + <see cref="IRhinoUndoRecorder"/> seam,无 RhinoCommon 依赖,可 source-link 单测。
    /// </summary>
    public sealed class RunUndoScope : IDisposable
    {
        readonly IRhinoUndoRecorder _recorder;
        readonly uint _serial;
        bool _ended;
        bool _rolledBack;

        RunUndoScope(IRhinoUndoRecorder recorder, Guid runId, string label, uint serial)
        {
            _recorder = recorder;
            RunId = runId;
            Label = label;
            _serial = serial;
        }

        public Guid RunId { get; }
        public string Label { get; }

        /// <summary>记录已成功开启且尚未关闭。</summary>
        public bool IsOpen => _serial != 0 && !_ended;

        /// <summary><see cref="Rollback"/> 已成功撤销本 run 的几何副作用(副作用报告的 <c>RolledBack</c>)。</summary>
        public bool RolledBack => _rolledBack;

        public static RunUndoScope Begin(IRhinoUndoRecorder recorder, Guid runId, string label)
        {
            if (recorder == null)
            {
                throw new ArgumentNullException(nameof(recorder));
            }
            string safeLabel = label ?? "";
            uint serial = recorder.BeginRecord(safeLabel);
            return new RunUndoScope(recorder, runId, safeLabel, serial);
        }

        /// <summary>失败/取消/超时路径:关闭记录并一步回滚该 run 的几何副作用。返回是否成功回滚。</summary>
        public bool Rollback()
        {
            End();
            if (_serial == 0 || _rolledBack)
            {
                return false;
            }
            _rolledBack = _recorder.Undo();
            return _rolledBack;
        }

        void End()
        {
            if (_ended)
            {
                return;
            }
            _ended = true;
            if (_serial != 0)
            {
                _recorder.EndRecord(_serial);
            }
        }

        public void Dispose()
        {
            End();
        }

        /// <summary>本 run 的撤销检查点信息;<see cref="UndoInfo.Complete"/> = 记录已开且已关(存在可一步撤销的 checkpoint)。</summary>
        public UndoInfo ToUndoInfo()
        {
            return new UndoInfo
            {
                RunId = RunId,
                Label = Label,
                Complete = _serial != 0 && _ended,
            };
        }
    }
}
