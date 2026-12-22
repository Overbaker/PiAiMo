// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Operations;
using Rhino;
using Rhino.DocObjects;
using Rhino.Geometry;
using System;
using System.Collections.Generic;
using System.Collections.Specialized;
using System.Drawing;
using System.Linq;

namespace AiMo.Rhino.Operations
{
    /// <summary>
    /// 五个 Rhino 操作组共用的换算与查找。放这里的标准只有一条:**两组以上真的在用**
    /// (design §14);单组自用的留在各自文件里。
    /// </summary>
    static class RhinoOperationSupport
    {
        /// <summary>按 id 取对象;取不到就抛 —— 让咽喉点统一转成 OperationExecutionFailed,handler 不自造报告。</summary>
        public static RhinoObject Require(this RhinoOperationContext context, Guid id)
        {
            RhinoObject item = context.Document.Objects.Find(id);
            if (item == null)
            {
                throw new ArgumentException($"No object with id {id} in the target document.");
            }
            return item;
        }

        public static Point3d ToPoint(this Point3? point) =>
            point == null ? Point3d.Origin : new Point3d(point.X, point.Y, point.Z);

        public static Vector3d ToVector(this Point3? vector) =>
            vector == null ? Vector3d.ZAxis : new Vector3d(vector.X, vector.Y, vector.Z);

        public static Point3 FromPoint(Point3d point) =>
            new Point3 { X = point.X, Y = point.Y, Z = point.Z };

        public static Color? ToColor(this ColorRgba? color) => color == null
            ? (Color?)null
            : Color.FromArgb(Clamp255(color.A), Clamp255(color.R), Clamp255(color.G), Clamp255(color.B));

        static int Clamp255(int value) => value < 0 ? 0 : value > 255 ? 255 : value;

        public static void RequirePositive(double value, string name)
        {
            if (!(value > 0))
            {
                throw new ArgumentException($"'{name}' must be greater than zero.");
            }
        }

        /// <summary>批量条目上限(design §15)。超限的批量该拆开发,而不是让一次调用无限长。</summary>
        public static IReadOnlyList<T> RequireBatch<T>(T[]? items, string name)
        {
            if (items == null || items.Length == 0)
            {
                throw new ArgumentException($"'{name}' must contain at least one item.");
            }
            if (items.Length > CommonOperationDtos.BatchItemCap)
            {
                throw new ArgumentException(
                    $"'{name}' has {items.Length} items, over the {CommonOperationDtos.BatchItemCap} cap.");
            }
            return items;
        }

        /// <summary>
        /// 按图层全路径找索引。**找不到就抛,绝不顺手建一个** —— 静默建层会让「图层名打错」
        /// 表现为「多了个空图层」而不是报错,用户要很久以后才发现。
        /// </summary>
        /// <summary>
        /// 文档里的**全部对象**。
        ///
        /// 🔴 **不要改成 `foreach (var o in doc.Objects)` 或先 `.Where(...)` 再枚举。**
        /// <c>ObjectTable.GetEnumerator()</c> 按默认 <c>ObjectEnumeratorSettings</c> 过滤,
        /// 会跳过隐藏对象**以及关闭图层上的对象**;而 <c>ICollection.CopyTo</c> 不过滤。
        ///
        /// 2026-08-08 在一份真实工程文件(OCT A4-405,306 层)上实测:
        /// `Objects.Count` 与 `CopyTo` 同为 **15540** 且无一为 null、无一 `IsDeleted`;
        /// `foreach` 只给 **1367**;`GetObjectList` 带上 Hidden+Locked+Lights 也只到 **13340**,
        /// 仍漏 2257 个(其中 1280 个在关闭的图层上,977 个在打开的图层上)。
        ///
        /// 这条差异曾以最坏的形式暴露:`get_objects` 不带过滤时 `ToList()` 走 LINQ 的
        /// <c>ICollection</c> 快路径拿到 15540,一旦传了 Layer 过滤就退回 `GetEnumerator()`,
        /// 逐层求和只剩 1367 —— **同一个算子因为一个不相干的参数而少看了 11 倍的文档**,且不报任何截断。
        /// </summary>
        public static IReadOnlyList<RhinoObject> AllObjects(this RhinoOperationContext context)
        {
            // CopyTo 是**显式接口实现**,不转型调不到 —— 这也正是它容易被 `foreach` 顶替的原因。
            var table = (ICollection<RhinoObject>)context.Document.Objects;
            var buffer = new RhinoObject[table.Count];
            table.CopyTo(buffer, 0);

            // 🔴 必须滤掉墓碑。`CopyTo` **不过滤**,删除过的对象仍留在表里 ——
            // 2026-08-10 真机实测:删掉唯一一个对象后 `Objects.Count` 不减(1→1),
            // 于是前后两次 SnapshotObjectIds 得到**同一个 id 集合** → EffectSet 判空 →
            // OperationHost 不 AdvanceGeneration → **乐观并发对这次删除完全失明**
            // (`Payload.Deleted=true` 但 `Effects.DeletedCount=0`、世代不动)。
            //
            // 这正是把 `foreach` 换成 `CopyTo` 时留下的对偶洞:`foreach` 会跳过墓碑,
            // 所以它**能**检测删除、但漏掉隐藏对象与关闭图层;`CopyTo` 反之。
            // 两者都不等于「所有存活对象」—— 要的是 CopyTo 减去 IsDeleted。
            return buffer.Where(x => x != null && !x.IsDeleted).ToArray();
        }

        public static int RequireLayerIndex(this RhinoOperationContext context, string fullPath)
        {
            int index = context.Document.Layers.FindByFullPath(fullPath, RhinoMath.UnsetIntIndex);
            if (index == RhinoMath.UnsetIntIndex)
            {
                throw new ArgumentException($"No layer with full path '{fullPath}'.");
            }
            return index;
        }

        /// <summary>把补丁应用到属性上。null 字段 = 不动(不是「清空」)。</summary>
        public static bool Apply(
            this ObjectAttributesPatch patch, RhinoOperationContext context, ObjectAttributes attributes)
        {
            bool changed = false;
            if (patch.Name != null)
            {
                attributes.Name = patch.Name;
                changed = true;
            }
            if (patch.Layer != null)
            {
                attributes.LayerIndex = context.RequireLayerIndex(patch.Layer);
                changed = true;
            }
            if (patch.Color != null)
            {
                attributes.ObjectColor = patch.Color.ToColor()!.Value;
                attributes.ColorSource = ObjectColorSource.ColorFromObject;
                changed = true;
            }
            if (patch.Visible != null)
            {
                attributes.Visible = patch.Visible.Value;
                changed = true;
            }
            return ApplyUserStrings(patch, attributes) || changed;
        }

        /// <summary>
        /// UserString 部分。语义**不在这里定义** —— 交给 <see cref="ObjectAttributesPatch.ApplyUserStrings"/>
        /// 那个纯函数,这里只把结果翻译成 Rhino 的 set / delete 调用。
        /// 两处各写一份必然漂移,而漂移的表现是「同一份补丁在真机上与在测试里做了不同的事」。
        ///
        /// 只写**真正的差量**:同值重写不发调用,免得白白惊动 <c>ModifyObjectAttributes</c> 事件,
        /// 那会让咽喉点把一次无变更的操作也当成原地变更去推进世代。
        /// </summary>
        static bool ApplyUserStrings(ObjectAttributesPatch patch, ObjectAttributes attributes)
        {
            if (patch.SetUserStrings == null && patch.DeleteUserStrings == null) return false;

            Dictionary<string, string> before = ReadUserStrings(attributes);
            var after = new Dictionary<string, string>(before, StringComparer.OrdinalIgnoreCase);
            if (!patch.ApplyUserStrings(after)) return false;

            foreach (string key in before.Keys.Where(k => !after.ContainsKey(k)).ToArray())
            {
                attributes.DeleteUserString(key);
            }
            foreach (KeyValuePair<string, string> entry in after)
            {
                if (before.TryGetValue(entry.Key, out string existing)
                    && string.Equals(existing, entry.Value, StringComparison.Ordinal))
                {
                    continue;
                }
                attributes.SetUserString(entry.Key, entry.Value);
            }
            return true;
        }

        /// <summary>
        /// 把 <c>NameValueCollection</c> 摊成键值字典。
        ///
        /// **比较器必须是 <c>OrdinalIgnoreCase</c>** —— Rhino 的 UserString 键就是大小写不敏感的
        /// (真机实测:先写 `KeyCase` 再写 `keycase`,键集仍是 `['KeyCase']`、计数仍是 1,
        /// 两种拼法读到同一个值)。用 Ordinal 的话,`keycase` 会被当成新键写进去,
        /// 而 Rhino 实际改的是已有的 `KeyCase` —— 于是"变没变"这个判断跟着算错,世代也就跟着错。
        /// </summary>
        public static Dictionary<string, string> ReadUserStrings(this ObjectAttributes attributes)
        {
            var result = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            NameValueCollection strings = attributes.GetUserStrings();
            foreach (string key in strings.AllKeys)
            {
                if (key != null) result[key] = strings[key] ?? "";
            }
            return result;
        }

        public static Brep RequireBrep(this RhinoOperationContext context, Guid id)
        {
            GeometryBase geometry = context.Require(id).Geometry;
            Brep brep = geometry as Brep ?? (geometry as Extrusion)?.ToBrep();
            if (brep == null)
            {
                throw new ArgumentException($"Object {id} is a {geometry.GetType().Name}, not a solid/surface.");
            }
            return brep;
        }

        public static Curve RequireCurve(this RhinoOperationContext context, Guid id)
        {
            Curve curve = context.Require(id).Geometry as Curve;
            if (curve == null)
            {
                throw new ArgumentException($"Object {id} is not a curve.");
            }
            return curve;
        }

        public static Guid[] AddAll(
            this RhinoOperationContext context, IEnumerable<GeometryBase> geometry, ObjectAttributes attributes)
        {
            var ids = new List<Guid>();
            foreach (GeometryBase item in geometry)
            {
                context.ThrowIfCancelled();
                Guid id = context.Document.Objects.Add(item, attributes);
                if (id != Guid.Empty) ids.Add(id);
            }
            if (ids.Count == 0)
            {
                throw new InvalidOperationException("The operation produced no geometry.");
            }
            return ids.ToArray();
        }

        /// <summary>删掉参与运算的输入。布尔/放样这类操作的语义是「用结果取代输入」。</summary>
        public static void DeleteAll(this RhinoOperationContext context, IEnumerable<Guid> ids)
        {
            foreach (Guid id in ids.Distinct())
            {
                context.Document.Objects.Delete(id, quiet: true);
            }
        }
    }
}
