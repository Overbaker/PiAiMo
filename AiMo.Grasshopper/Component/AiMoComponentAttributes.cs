// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using Grasshopper.GUI;
using Grasshopper.GUI.Canvas;
using Grasshopper.Kernel;
using Grasshopper.Kernel.Attributes;
using System;
using System.Drawing;
using System.Drawing.Drawing2D;

namespace AiMo.Grasshopper.Component
{
    class AiMoComponentAttributes : GH_ComponentAttributes
    {
        readonly AiMoComponent owner;
        readonly Font displayTagFont;
        readonly Brush displayTagBrush;
        readonly Brush displayTagBackgroundBrush;
        readonly Pen displayTagBorderPen;
        RectangleF displayTagBounds = RectangleF.Empty;
        string displayTagText = "";

        public AiMoComponentAttributes(AiMoComponent component) : base(component)
        {
            owner = component;
            displayTagFont = new Font(GH_FontServer.StandardAdjusted.FontFamily, 6.5f, FontStyle.Regular);
            displayTagBrush = new SolidBrush(Color.FromArgb(104, 109, 118));
            displayTagBackgroundBrush = new SolidBrush(Color.FromArgb(228, 244, 246, 248));
            displayTagBorderPen = new Pen(Color.FromArgb(212, 221, 226, 232), 1f);
        }

        public override GH_ObjectResponse RespondToMouseDoubleClick(GH_Canvas sender, GH_CanvasMouseEvent e)
        {
            if (m_innerBounds.Contains(e.CanvasLocation))
            {
                owner.OpenAiMoScriptsWindow();
                return GH_ObjectResponse.Release;
            }
            return base.RespondToMouseDoubleClick(sender, e);
        }

        public override bool IsPickRegion(PointF point)
        {
            return displayTagBounds.Contains(point) || owner.ComponentAdditionalIsPickRegion(point) || base.IsPickRegion(point);
        }

        public override GH_ObjectResponse RespondToMouseDown(GH_Canvas sender, GH_CanvasMouseEvent e)
        {
            if (displayTagBounds.Contains(e.CanvasLocation))
            {
                owner.CopyInstanceGuidToClipboard();
                return GH_ObjectResponse.Release;
            }
            return owner.ComponentAdditionalRespondToMouseDown(sender, e);
        }

        public GH_ObjectResponse RespondToMouseDownBase(GH_Canvas sender, GH_CanvasMouseEvent e)
        {
            return base.RespondToMouseDown(sender, e);
        }

        public override GH_ObjectResponse RespondToMouseMove(GH_Canvas sender, GH_CanvasMouseEvent e)
        {
            return owner.ComponentAdditionalRespondToMouseMove(sender, e);
        }

        public GH_ObjectResponse RespondToMouseMoveBase(GH_Canvas sender, GH_CanvasMouseEvent e)
        {
            return base.RespondToMouseMove(sender, e);
        }

        public override GH_ObjectResponse RespondToMouseUp(GH_Canvas sender, GH_CanvasMouseEvent e)
        {
            return owner.ComponentAdditionalRespondToMouseUp(sender, e);
        }

        public GH_ObjectResponse RespondToMouseUpBase(GH_Canvas sender, GH_CanvasMouseEvent e)
        {
            return base.RespondToMouseUp(sender, e);
        }

        protected override void Layout()
        {
            Pivot = GH_Convert.ToPoint(Pivot);
            m_innerBounds = LayoutComponentBox(base.Owner);

            int minLeft = 120;
            int num = 0;
            foreach (IGH_Param item in owner.Params.Input)
            {
                num = Math.Max(num, GH_FontServer.StringWidth(item.NickName, GH_FontServer.StandardAdjusted));
            }
            foreach (IGH_Param item in owner.Params.Output)
            {
                num = Math.Max(num, GH_FontServer.StringWidth(item.NickName, GH_FontServer.StandardAdjusted));
            }

            displayTagText = owner.DisplayTag;
            int displayTagWidth = GH_FontServer.StringWidth(displayTagText, displayTagFont) + 12;
            num = Math.Max(Math.Max(num + 6, 12), displayTagWidth);
            if (num < minLeft)
            {
                num = minLeft;
            }

            if (m_innerBounds.Width < num)
            {
                int dis = num - (int)m_innerBounds.Width;
                m_innerBounds.Width += dis;
                m_innerBounds.X -= dis;
            }

            LayoutInputParams(base.Owner, m_innerBounds);
            LayoutOutputParams(base.Owner, m_innerBounds);

            RectangleF newBounds = LayoutBounds(base.Owner, m_innerBounds);
            float displayTagHeight = displayTagFont.Height + 6f;
            float pillWidth = Math.Min(newBounds.Width - 8f, displayTagWidth + 6f);
            float pillX = newBounds.X + ((newBounds.Width - pillWidth) / 2f);
            displayTagBounds = new RectangleF(pillX, newBounds.Bottom + 2f, pillWidth, displayTagHeight);
            newBounds.Height += displayTagHeight + 2f;
            Bounds = newBounds;
            owner.ComponentAdditionalLayout(Bounds);
        }

        protected override void Render(GH_Canvas canvas, Graphics graphics, GH_CanvasChannel channel)
        {
            base.Render(canvas, graphics, channel);
            if (channel == GH_CanvasChannel.Objects)
            {
                SmoothingMode previousSmoothingMode = graphics.SmoothingMode;
                graphics.SmoothingMode = SmoothingMode.AntiAlias;
                using (GraphicsPath path = CreateRoundedCapsulePath(displayTagBounds))
                {
                    graphics.FillPath(displayTagBackgroundBrush, path);
                    graphics.DrawPath(displayTagBorderPen, path);
                }
                using (StringFormat stringFormat = new StringFormat()
                {
                    Alignment = StringAlignment.Center,
                    LineAlignment = StringAlignment.Center,
                })
                {
                    graphics.DrawString(displayTagText, displayTagFont, displayTagBrush, displayTagBounds, stringFormat);
                }
                graphics.SmoothingMode = previousSmoothingMode;
                owner.ComponentAdditionalRender(canvas, graphics);
            }
        }

        static GraphicsPath CreateRoundedCapsulePath(RectangleF bounds)
        {
            float radius = Math.Max(2f, Math.Min(bounds.Height / 2f, 7f));
            float diameter = radius * 2f;
            GraphicsPath path = new GraphicsPath();
            path.AddArc(bounds.X, bounds.Y, diameter, diameter, 90, 180);
            path.AddArc(bounds.Right - diameter, bounds.Y, diameter, diameter, 270, 180);
            path.CloseFigure();
            return path;
        }
    }
}
