// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using Grasshopper.Kernel;
using Rhino.Display;
using Rhino.DocObjects;
using Rhino.Geometry;
using System.Collections.Generic;
using System.Drawing;
using AiMo.Core.Preview;
using AiMo.Core.ScriptInstance;

namespace AiMo.Grasshopper.ScriptInstance.Preview
{
    class Previewer
    {

        public BoundingBox ClippingBox = BoundingBox.Empty;
        public void Clear()
        {
            previewObjectsMeshes.Clear();
            previewObjectsWires.Clear();
            ClippingBox = BoundingBox.Empty;
        }

        public static Color DefaultColor = Color.FromArgb(150, 2, 45, 80);

        readonly List<PreviewObject> previewObjectsMeshes = new List<PreviewObject>();
        readonly List<PreviewObject> previewObjectsWires = new List<PreviewObject>();

        public bool IsEmpty => previewObjectsMeshes.Count + previewObjectsWires.Count == 0;
        public void DrawViewportMeshes(IGH_PreviewArgs e)
        {
            foreach (PreviewObject previewObject in previewObjectsMeshes)
            {
                try
                {
                    if (previewObject != null && previewObject.Enable)
                    {
                        previewObject.Draw(e.Display);
                    }
                }
                catch
                {
                }
            }
        }
        public void DrawViewportWires(IGH_PreviewArgs e)
        {
            foreach (PreviewObject previewObject in previewObjectsWires)
            {
                try
                {
                    if (previewObject != null && previewObject.Enable)
                    {
                        previewObject.Draw(e.Display);
                    }
                }
                catch
                {
                }
            }
        }

        void AddWireObject(PreviewObject obj)
        {
            previewObjectsWires.Add(obj);
            ClippingBox.Union(obj.ClippingBox);
        }
        void AddMeshObject(PreviewObject obj)
        {
            previewObjectsMeshes.Add(obj);
            ClippingBox.Union(obj.ClippingBox);
        }
        public void Preview(Vector3d vector3d, Point3d from, Color color)
        {
            PreviewObject previewObject = PreviewFactory.CreateVector(vector3d, from, color);
            if (previewObject != null) AddWireObject(previewObject);
        }
        public void Preview(object geo, Color color)
        {
            PreviewObject previewObject = PreviewFactory.Create(geo, color);
            if (previewObject == null) return;

            // 趟次由类型自己声明,宿主不再各写一份「哪些算 mesh」。
            if (previewObject.DrawsInShadedPass) AddMeshObject(previewObject);
            else AddWireObject(previewObject);
        }


    }
}
