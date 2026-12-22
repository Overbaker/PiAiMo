// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using Rhino;

namespace AiMo.Rhino.Pipeline
{
    /// <summary><see cref="IRhinoUndoRecorder"/> 真机适配器:包 <see cref="RhinoDoc"/> 的 undo 记录 API(UI 线程调用)。</summary>
    sealed class RhinoDocUndoRecorder : IRhinoUndoRecorder
    {
        readonly RhinoDoc _doc;

        public RhinoDocUndoRecorder(RhinoDoc doc)
        {
            _doc = doc;
        }

        public uint BeginRecord(string label) => _doc.BeginUndoRecord(label);

        public void EndRecord(uint serial) => _doc.EndUndoRecord(serial);

        public bool Undo() => _doc.Undo();
    }
}
