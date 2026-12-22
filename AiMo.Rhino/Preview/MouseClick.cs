// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: 预览 overlay 点击交互（关闭预览）。
// 评价: 交互逻辑清晰。
// 建议: 可增加防抖与状态提示。
using Rhino;
using Rhino.UI;

namespace AiMo.Rhino.Preview
{
    class MouseClick : MouseCallback
    {
        readonly Previewer owner;
        public MouseClick(Previewer owner)
        {
            this.owner = owner;
        }
        bool _mouseDown = false;

        /// <summary>overlay 只画在目标文档的视口里,所以点击也只该在那里生效(task 8.1c5)。</summary>
        bool IsTargetDocumentView(MouseCallbackEventArgs e)
        {
            return owner.IsTargetDocument(e?.View?.Document);
        }

        protected override void OnEndMouseUp(MouseCallbackEventArgs e)
        {
            if (_mouseDown && IsTargetDocumentView(e) && owner.PreviewRec.Contains(e.ViewportPoint))
            {
                _mouseDown = false;
                owner.ClosePreview();
            }
        }
        protected override void OnMouseDown(MouseCallbackEventArgs e)
        {
            if ((!owner.IsEmpty) && IsTargetDocumentView(e) && owner.PreviewRec.Contains(e.ViewportPoint))
            {
                e.Cancel = true;
                _mouseDown = true;
                owner.RedrawTarget();
            }
        }
    }
}


